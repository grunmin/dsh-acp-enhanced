#!/usr/bin/env node
/**
 * Keyless boot smoke test for CI: initialize → session/new → slash commands
 * with no model calls (no DEEPSEEK_API_KEY needed). Proves the npm-installed
 * bundle boots, serves the ACP handshake and config-option surface, and
 * handles adapter slash commands (/status, /model) without a model turn.
 *
 * The dsh CLI must be on PATH. The profile is created on demand from this
 * checkout via `dsh plugin --profile <name> add link:<repo>` so the test is
 * self-contained.
 */
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import readline from 'node:readline'
import { dshHome } from './lib/dsh-home.mjs'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const profile = `acp-ci-${process.pid}`

// Deterministic ordering coverage: slow the config-option assembly so the
// command broadcast must cross real event-loop turns (the cold-runner
// condition that raced it past the session/new response on CI). Unset to
// run against an un-delayed server.
process.env.DSH_TEST_SLOW_CATALOG_MS = process.env.DSH_TEST_SLOW_CATALOG_MS ?? '150'

let failed = 0
function check(label, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failed += 1
}

// Create the profile from this checkout (link: keeps it free of npm state).
const setup = spawnSync('dsh', ['plugin', '--profile', profile, 'add', `link:${repo}`], {
  stdio: ['ignore', 'pipe', 'pipe'],
})
if (setup.status !== 0) {
  console.error(String(setup.stderr))
  console.error('FAIL  could not create profile via dsh plugin add')
  process.exit(1)
}
const child = spawn('dsh', ['--profile', profile], { stdio: ['pipe', 'pipe', 'pipe'] })
// The boot's own stderr is forwarded (CI needs it in the log) *and* kept: a
// bundle the host's peer gate rejects does not fail the boot — the profile just
// silently loses that bundle's whole patch layer — so the only evidence is this
// line, and it has to make the smoke leg red.
let bootStderr = ''
child.stderr.on('data', (data) => {
  bootStderr += String(data)
  process.stderr.write(data)
})
const pending = new Map()
const notifications = []
/** Wire arrival order: responses vs notifications, for ordering assertions. */
const orderMarks = []
let lastMethod = ''
let seq = 0

readline.createInterface({ input: child.stdout }).on('line', (line) => {
  if (!line.trim()) return
  let msg
  try {
    msg = JSON.parse(line)
  } catch {
    return
  }
  if (msg.id !== undefined) {
    const resolve = pending.get(msg.id)
    if (resolve) {
      pending.delete(msg.id)
      orderMarks.push({ kind: 'response', method: lastMethod })
      resolve(msg)
    }
    return
  }
  const params = msg.params ?? msg
  notifications.push(params)
  orderMarks.push({ kind: 'notification', sessionUpdate: params.update?.sessionUpdate })
})

const waitFor = async (predicate, timeoutMs = 8000) => {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const hit = notifications.find(predicate)
    if (hit !== undefined) return hit
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  return notifications.find(predicate)
}

function rpc(method, params, timeoutMs = 30000) {
  const id = String(++seq)
  lastMethod = method
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(new Error(`timeout: ${method}`))
    }, timeoutMs)
    pending.set(id, (msg) => {
      clearTimeout(timer)
      if (msg.error !== undefined) reject(new Error(`${method}: ${JSON.stringify(msg.error)}`))
      else resolve(msg.result)
    })
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
  })
}

/**
 * Like `rpc`, but resolves the whole JSON-RPC message instead of unwrapping
 * `result`. A wire-contract assertion needs the error *code* a client actually
 * reads (`-32602` invalid params versus the generic `-32603` a raw handler
 * throw produces), and the plain helper flattens that structure into a string.
 */
function rpcMessage(method, params, timeoutMs = 30000) {
  const id = String(++seq)
  lastMethod = method
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(new Error(`timeout: ${method}`))
    }, timeoutMs)
    pending.set(id, (msg) => {
      clearTimeout(timer)
      resolve(msg)
    })
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
  })
}

async function main() {
  try {
    const init = await rpc('initialize', { protocolVersion: 1, clientCapabilities: {} })
    check('initialize succeeds', init.agentInfo?.name === 'deepseek-harness-acp-enhanced')
    check('agent version present', typeof init.agentInfo?.version === 'string')

    const created = await rpc('session/new', { cwd: process.cwd(), mcpServers: [] })
    const sessionId = created.sessionId
    check('session/new returns a session id', typeof sessionId === 'string')
    const ids = (created.configOptions ?? []).map((option) => option.id)
    check('config options advertised', ['model', 'permission_preset'].every((id) => ids.includes(id)), ids.join(','))
    check('permission modes advertised', Array.isArray(created.modes?.availableModes) && created.modes.availableModes.length >= 3)

    // The ACP mode list and the `permission_preset` config option are two views
    // of one table — both are built from `permissionPresets.optionOf()` — so
    // they must agree option-for-option on id/value, label and description.
    // Drift here is how the mode UI and the dropdown start disagreeing.
    const presetOption = (created.configOptions ?? []).find((o) => o.id === 'permission_preset')
    const advertisedModes = created.modes?.availableModes ?? []
    const presetShape = (entries) => entries
      .map((entry) => [String(entry.id ?? entry.value ?? ''), entry.name, entry.description ?? null])
      .sort((a, b) => a[0].localeCompare(b[0]))
    check('permission_preset options match the advertised modes',
      presetOption !== undefined && advertisedModes.length === presetOption.options.length
        && JSON.stringify(presetShape(advertisedModes)) === JSON.stringify(presetShape(presetOption.options)),
      `modes=${JSON.stringify(presetShape(advertisedModes))} options=${JSON.stringify(presetShape(presetOption?.options ?? []))}`)

    // ── multi-root workspaces: capability + lifecycle params ─────────────────
    // Zed renders "This agent doesn't currently support multi-root workspaces"
    // unless initialize advertises sessionCapabilities.additionalDirectories;
    // once advertised it sends every workspace root on session/new|load.
    const extraRoot = path.resolve(repo, 'lib')
    check('initialize advertises additionalDirectories',
      init.agentCapabilities?.sessionCapabilities?.additionalDirectories !== undefined)
    check('initialize advertises session/resume',
      init.agentCapabilities?.sessionCapabilities?.resume !== undefined)
    const multi = await rpc('session/new', {
      cwd: process.cwd(),
      additionalDirectories: [extraRoot, extraRoot, process.cwd()],
      mcpServers: [],
    })
    check('session/new accepts additionalDirectories', typeof multi.sessionId === 'string')
    // The JSONL persistence header becomes listable asynchronously; poll briefly.
    let listedMulti
    for (let attempt = 0; attempt < 20 && listedMulti === undefined; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 250))
      const listed = await rpc('session/list', { cwd: process.cwd() })
      listedMulti = (listed.sessions ?? []).find((s) => s.sessionId === multi.sessionId)
    }
    check('session/list reports the deduped additional roots',
      JSON.stringify(listedMulti?.additionalDirectories ?? []) === JSON.stringify([extraRoot]),
      JSON.stringify(listedMulti?.additionalDirectories ?? null))
    const reloaded = await rpc('session/load', {
      sessionId: multi.sessionId,
      cwd: process.cwd(),
      additionalDirectories: [extraRoot],
      mcpServers: [],
    })
    // Both fields are a compatibility promise (issue #13): a restoring client
    // gets model/mode state from this response alone — the history replay
    // carries conversation, never config — so a refactor that drops one is
    // silent. `modes` is the transition-period field; `configOptions` is the
    // preferred surface. Pin both on the wire.
    check('session/load returns both configOptions and modes',
      reloaded !== undefined
        && Array.isArray(reloaded.configOptions)
        && (reloaded.configOptions ?? []).some((option) => option.id === 'model')
        && Array.isArray(reloaded.modes?.availableModes) && reloaded.modes.availableModes.length >= 3,
      JSON.stringify(Object.keys(reloaded ?? {})))

    // Change one durable permission knob before the fork so the child's
    // inherited prefix is observable on the wire without a model turn.
    const forkMode = reloaded.modes?.availableModes?.find((mode) => mode.id !== reloaded.modes.currentModeId)
    await rpc('session/set_mode', { sessionId: multi.sessionId, modeId: forkMode?.id })

    // ── session/resume and conditional session/delete ────────────────────────
    // resume attaches a stored session without replaying its history (that
    // stays session/load's job), and delete is advertised only when the
    // mounted persistence backend reports the capability (0.4 JSONL).
    await rpc('session/prompt', { sessionId: multi.sessionId, prompt: [{ type: 'text', text: '/status' }] })
    await rpc('session/close', { sessionId: multi.sessionId })

    // ── session/fork (unstable ACP) ──────────────────────────────────────────
    // Advertised on hosts with the 0.3+ sessionData layer; the child inherits
    // the source's stored history and keeps its own live record.
    let forked
    if (init.agentCapabilities?.sessionCapabilities?.fork !== undefined) {
      const badCursor = await rpcMessage('session/fork', {
        sessionId: multi.sessionId,
        cursorId: 'unannounced-cursor',
        cwd: process.cwd(),
        additionalDirectories: [extraRoot],
        mcpServers: [],
      })
      check('session/fork rejects an unannounced cursor as invalid params',
        badCursor?.error?.code === -32602, JSON.stringify(badCursor?.error).slice(0, 160))
      forked = await rpc('session/fork', {
        sessionId: multi.sessionId,
        cwd: process.cwd(),
        additionalDirectories: [extraRoot],
        mcpServers: [],
      })
      check('session/fork returns a new session with configOptions and modes',
        typeof forked?.sessionId === 'string' && forked.sessionId !== multi.sessionId
          && (forked.configOptions ?? []).some((option) => option.id === 'model')
          && Array.isArray(forked.modes?.availableModes) && forked.modes.availableModes.length >= 3,
        JSON.stringify(Object.keys(forked ?? {})))
      check('the forked session inherits the source permission mode',
        forked.modes?.currentModeId === forkMode?.id,
        `forked=${JSON.stringify(forked.modes?.currentModeId)} expected=${JSON.stringify(forkMode?.id)}`)
      const forkedPrompt = await rpc('session/prompt', {
        sessionId: forked.sessionId,
        prompt: [{ type: 'text', text: '/status' }],
      })
      check('the forked session accepts a prompt', forkedPrompt?.stopReason === 'end_turn',
        JSON.stringify(forkedPrompt))
      const listedFork = await rpc('session/list', { cwd: process.cwd() })
      check('session/list reports the forked session',
        (listedFork.sessions ?? []).some((s) => s.sessionId === forked.sessionId))
    } else {
      const unsupportedFork = await rpcMessage('session/fork', {
        sessionId: multi.sessionId,
        cwd: process.cwd(),
        additionalDirectories: [],
        mcpServers: [],
      })
      check('undeclared session/fork answers method not found',
        unsupportedFork?.error?.code === -32601, JSON.stringify(unsupportedFork?.error).slice(0, 160))
    }
    const replayMark = notifications.length
    const resumed = await rpc('session/resume', {
      sessionId: multi.sessionId,
      cwd: process.cwd(),
      additionalDirectories: [extraRoot],
      mcpServers: [],
    })
    check('session/resume returns both configOptions and modes',
      Array.isArray(resumed.configOptions)
        && resumed.configOptions.some((option) => option.id === 'model')
        && Array.isArray(resumed.modes?.availableModes) && resumed.modes.availableModes.length >= 3,
      JSON.stringify(Object.keys(resumed)))
    check('session/resume keeps the persisted permission mode',
      resumed.modes?.currentModeId === forkMode?.id,
      `resumed=${JSON.stringify(resumed.modes?.currentModeId)} expected=${JSON.stringify(forkMode?.id)}`)
    await new Promise((resolve) => setTimeout(resolve, 150))
    check('session/resume does not replay the stored history',
      !notifications.slice(replayMark).some((n) => n.sessionId === multi.sessionId
        && n.update?.sessionUpdate === 'agent_message_chunk'))

    let liveFork
    if (init.agentCapabilities?.sessionCapabilities?.fork !== undefined) {
      liveFork = await rpc('session/fork', {
        sessionId: multi.sessionId,
        cwd: process.cwd(),
        additionalDirectories: [extraRoot],
        mcpServers: [],
      })
      check('session/fork accepts a live source session',
        typeof liveFork?.sessionId === 'string'
          && liveFork.sessionId !== multi.sessionId && liveFork.sessionId !== forked?.sessionId,
        JSON.stringify({ liveFork: liveFork?.sessionId, coldFork: forked?.sessionId }))
    }
    if (init.agentCapabilities?.sessionCapabilities?.delete !== undefined) {
      const deleted = await rpc('session/delete', { sessionId: multi.sessionId })
      check('session/delete accepts a live session and returns an empty object',
        deleted !== null && typeof deleted === 'object' && Object.keys(deleted).length === 0,
        JSON.stringify(deleted))
      const afterDelete = await rpc('session/list', { cwd: process.cwd() })
      check('session/list omits a deleted session',
        !(afterDelete.sessions ?? []).some((s) => s.sessionId === multi.sessionId))
      const resumeDeleted = await rpcMessage('session/resume', {
        sessionId: multi.sessionId,
        cwd: process.cwd(),
        additionalDirectories: [],
        mcpServers: [],
      })
      check('resuming a deleted session fails',
        resumeDeleted.error !== undefined, JSON.stringify(resumeDeleted.error).slice(0, 160))
      const again = await rpc('session/delete', { sessionId: multi.sessionId })
      check('session/delete is idempotent for an absent session',
        again !== null && typeof again === 'object' && Object.keys(again).length === 0,
        JSON.stringify(again))
      for (const child of [forked, liveFork]) {
        if (child === undefined) continue
        const deletedChild = await rpc('session/delete', { sessionId: child.sessionId })
        check('session/delete removes a live forked session',
          deletedChild !== null && typeof deletedChild === 'object' && Object.keys(deletedChild).length === 0,
          JSON.stringify(deletedChild))
        const afterChildDelete = await rpc('session/list', { cwd: process.cwd() })
        check('session/list omits the deleted forked session',
          !(afterChildDelete.sessions ?? []).some((s) => s.sessionId === child.sessionId))
      }
    } else {
      const unsupported = await rpcMessage('session/delete', { sessionId: multi.sessionId })
      check('undeclared session/delete answers method not found',
        unsupported?.error?.code === -32601, JSON.stringify(unsupported?.error).slice(0, 160))
    }
    const bad = await rpc('session/new', {
      cwd: process.cwd(),
      additionalDirectories: ['relative/path'],
      mcpServers: [],
    }).then(() => null, (error) => error)
    check('relative additionalDirectories rejected as invalid params',
      bad !== null && /absolute path/.test(bad.message), String(bad?.message))

    // A session id this bridge never issued: -32002 with `data.sessionId` is
    // what a client uses to drop a stale thread. `invalidParams` (what the
    // bridge answered before the 2.x mapping) reads as a caller bug instead.
    const staleId = '11111111-1111-4111-8111-111111111111'
    const stale = await rpcMessage('session/prompt', {
      sessionId: staleId,
      prompt: [{ type: 'text', text: 'hi' }],
    })
    check('an unknown session answers -32002, not invalid params',
      stale?.error?.code === -32002, JSON.stringify(stale?.error).slice(0, 160))
    check('the session-not-found error carries data.sessionId',
      stale?.error?.data?.sessionId === staleId, JSON.stringify(stale?.error?.data))

    // Slash commands: the adapter advertises them and handles them without a
    // model turn (this whole test runs without any API key).
    const commandsUpdate = await waitFor(
      (n) => n.update?.sessionUpdate === 'available_commands_update'
        && n.sessionId === sessionId,
    )
    const names = (commandsUpdate?.update?.availableCommands ?? []).map((c) => c.name)
    check('available_commands_update advertised', names.includes('status') && names.includes('model'), names.join(','))

    // Regression: the broadcast must be written AFTER the session/new response.
    // The session id is generated server-side, so a client cannot route session
    // notifications until that response arrives; a pre-response broadcast is
    // dropped and the slash menu stays empty.
    const newIdx = orderMarks.findIndex((m) => m.kind === 'response' && m.method === 'session/new')
    const cmdIdx = orderMarks.findIndex((m) => m.kind === 'notification' && m.sessionUpdate === 'available_commands_update')
    check('commands broadcast after session/new response', newIdx !== -1 && cmdIdx > newIdx, `response@${newIdx} commands@${cmdIdx}`)

    const status = await rpc('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: '/status' }],
    })
    check('/status settles without a model turn', status.stopReason === 'end_turn', JSON.stringify(status))
    const statusChunk = notifications.find(
      (n) => n.sessionId === sessionId && n.update?.sessionUpdate === 'agent_message_chunk',
    )
    check('/status replied with text', typeof statusChunk?.update?.content?.text === 'string'
      && statusChunk.update.content.text.includes('route'), statusChunk?.update?.content?.text)

    // ── prompt content: the embedded text resource (issue #19) ──────────────
    // JetBrains turns the editor caret/selection into an ACP `resource` block
    // and sends it even though `promptCapabilities.embeddedContext` is false.
    // The bridge answered -32602 for it, which that client treats as fatal and
    // answers by killing the agent process, so one unadvertised context block
    // took the whole session down. A text resource must fold into the prompt;
    // the binary half of the same union must still be refused by name — and a
    // refusal must leave the session alive.
    const resourceMark = notifications.length
    const resourceStatus = await rpc('session/prompt', {
      sessionId,
      prompt: [
        { type: 'text', text: '/status' },
        {
          type: 'resource',
          resource: {
            uri: 'file:///w/sample.py',
            mimeType: 'application/json',
            text: JSON.stringify({ offsetEncoding: 'byte', selections: [{ startOffset: 0, endOffset: 7 }] }),
          },
        },
      ],
    })
    check('a text resource prompt settles instead of rejecting',
      resourceStatus.stopReason === 'end_turn', JSON.stringify(resourceStatus))
    check('the slash line still runs with a resource attached', notifications.slice(resourceMark).some(
      (n) => n.sessionId === sessionId && n.update?.sessionUpdate === 'agent_message_chunk'
        && String(n.update.content?.text ?? '').includes('route'),
    ))

    const binaryReply = await rpcMessage('session/prompt', {
      sessionId,
      prompt: [{ type: 'resource', resource: { uri: 'file:///w/a.bin', blob: 'AAAA' } }],
    })
    check('a binary resource is refused as invalid params, by name',
      binaryReply.error?.code === -32602
        && /unsupported prompt content type: resource \(binary\)/.test(String(binaryReply.error?.message)),
      JSON.stringify(binaryReply.error))

    const survived = await rpc('session/prompt', { sessionId, prompt: [{ type: 'text', text: '/status' }] })
    check('the session survives a refused resource', survived.stopReason === 'end_turn', JSON.stringify(survived))

    const model = await rpc('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: '/model' }],
    })
    check('/model settles without a model turn', model.stopReason === 'end_turn')
    // Assert against the session's OWN route, not a hardcoded model id: the
    // catalog lists only the routed provider's models, so ids from another
    // provider legitimately never appear (this hardcoded expectation failed
    // on every non-DeepSeek-routed profile).
    const modelRoute = String((created.configOptions ?? []).find((o) => o.id === 'model')?.currentValue ?? '')
    check('/model lists the catalog', modelRoute.length > 0 && notifications.some(
      (n) => n.sessionId === sessionId && n.update?.sessionUpdate === 'agent_message_chunk'
        && n.update.content?.text?.includes(modelRoute),
    ), modelRoute)

    // ── config options: model switch + effort resilience (all keyless) ──────
    // Regression 1 (the "cannot switch models" report): Zed re-applies its
    // saved default_config_options on every session, and a model switch
    // carries the session's current effort onto the new model. An effort the
    // target model does not offer used to reject the whole switch, snapping
    // the dropdown back. It must reset to the model default instead.
    const effortOption = (created.configOptions ?? []).find((o) => o.id === 'reasoning_effort')
    const legalEfforts = (effortOption?.options ?? []).map((o) => String(o.value))
    // Pick a vocabulary-legal effort the routed model does not declare.
    const illegal = ['medium', 'low', 'xhigh', 'minimal'].find((id) => !legalEfforts.includes(id))
    if (effortOption !== undefined && illegal !== undefined) {
      const dropped = await rpc('session/set_config_option', { sessionId, configId: 'reasoning_effort', value: illegal })
      const after = (dropped.configOptions ?? []).find((o) => o.id === 'reasoning_effort')
      // Non-empty and vocabulary-legal: the per-model fallback chain replaced
      // the dropped effort with the model's own default (or its first offered
      // effort) instead of an empty selection that renders as "unknown".
      check('unsupported effort resets to a legal non-empty effort instead of unknown',
        after !== undefined && String(after.currentValue) !== '' && legalEfforts.includes(String(after.currentValue)),
        `sent=${illegal} current=${JSON.stringify(after?.currentValue)}`)
    } else {
      console.log(`SKIP  unsupported-effort reset (effort option: ${effortOption !== undefined ? 'all candidates legal' : 'absent'})`)
    }

    // Regression 2: the dropdown path itself — switching models must succeed.
    // Use a target the advertised catalog actually offers (provider-agnostic).
    const modelOption = (created.configOptions ?? []).find((o) => o.id === 'model')
    const modelValues = (modelOption?.options ?? []).flatMap((group) => (group.options ?? []).map((o) => String(o.value)))
    const origModelValue = modelOption?.currentValue
    const origEffortOption = (created.configOptions ?? []).find((o) => o.id === 'reasoning_effort')
    const origEfforts = (origEffortOption?.options ?? []).map((o) => String(o.value))
    const origEffortBefore = origEffortOption?.currentValue
    const alt = modelValues.find((value) => value !== origModelValue)
    if (alt !== undefined) {
      const switched = await rpc('session/set_config_option', { sessionId, configId: 'model', value: alt })
      const after = (switched.configOptions ?? []).find((o) => o.id === 'model')
      check('model switch via set_config_option succeeds', after?.currentValue === alt,
        `target=${alt} current=${JSON.stringify(after?.currentValue)}`)

      // Regression 3: per-model effort memory. The switch carries the old
      // model's effort onto the new one; the target must end up with a
      // non-empty, legal effort (never "unknown"). Then switch back and
      // assert the original route's effort is restored.
      const altEffort = (switched.configOptions ?? []).find((o) => o.id === 'reasoning_effort')
      const altEfforts = (altEffort?.options ?? []).map((o) => String(o.value))
      check('effort after model switch is non-empty and legal',
        altEffort === undefined || (String(altEffort.currentValue) !== '' && altEfforts.includes(String(altEffort.currentValue))),
        `current=${JSON.stringify(altEffort?.currentValue)}`)
      // Nudge the new model to a different legal effort, then switch back.
      const different = altEfforts.find((value) => value !== String(altEffort?.currentValue))
      if (altEffort !== undefined && different !== undefined) {
        await rpc('session/set_config_option', { sessionId, configId: 'reasoning_effort', value: different })
        const switchedBack = await rpc('session/set_config_option', { sessionId, configId: 'model', value: origModelValue })
        const backEffort = (switchedBack.configOptions ?? []).find((o) => o.id === 'reasoning_effort')
        const backEfforts = (backEffort?.options ?? []).map((o) => String(o.value))
        const sameVocabulary = JSON.stringify(backEfforts) === JSON.stringify(origEfforts)
        check('switch-back keeps a legal non-empty effort',
          backEffort === undefined || (String(backEffort.currentValue) !== '' && backEfforts.includes(String(backEffort.currentValue))),
          `current=${JSON.stringify(backEffort?.currentValue)}`)
        if (sameVocabulary) {
          // Same vocabulary: the carried effort is legal on the way back, so
          // the session simply keeps it (this is what the memory restores).
          check('switch-back keeps the carried effort (same vocabulary)',
            backEffort === undefined || String(backEffort.currentValue) === different,
            `restored=${JSON.stringify(backEffort?.currentValue)} expected=${different}`)
        } else {
          // Different vocabulary: the carried effort is unsupported on the way
          // back, so the per-model memory must restore the original effort.
          check('switch-back restores the remembered effort (different vocabulary)',
            backEffort === undefined || String(backEffort.currentValue) === String(origEffortBefore),
            `restored=${JSON.stringify(backEffort?.currentValue)} expected=${JSON.stringify(origEffortBefore)}`)
        }
      } else {
        console.log(`SKIP  effort memory restore (no alternate effort${altEffort === undefined ? '; model has no effort option' : ''})`)
      }
    } else {
      console.log('SKIP  model switch (only one advertised model)')
    }

    // Regression 5: an unroutable route must surface as invalid params that
    // name the route, not as the generic wire internal error a raw handler throw
    // turns into — and the session must keep the route it already had. Asserted
    // on the message rather than the unwrapped result: the *code* is the
    // contract here (a dropdown that silently snaps back teaches nobody why).
    const unroutable = await rpcMessage('session/set_config_option', {
      sessionId, configId: 'model', value: 'no-such-provider/no-such-model',
    })
    check('an unroutable model surfaces as invalid params (-32602), not -32603',
      unroutable.error?.code === -32602, JSON.stringify(unroutable.error ?? unroutable.result))
    check('the unroutable-model error names the route',
      /no-such-provider\/no-such-model/.test(String(unroutable.error?.message ?? '')),
      JSON.stringify(unroutable.error?.message ?? ''))
    if (unroutable.error !== undefined && origModelValue !== undefined) {
      const mark = notifications.length
      await rpc('session/prompt', { sessionId, prompt: [{ type: 'text', text: '/status' }] })
      const statusAfter = notifications.slice(mark)
        .filter((n) => n.update?.sessionUpdate === 'agent_message_chunk')
        .map((n) => n.update.content?.text ?? '').join('\n')
      check('a failed switch leaves the session on its current route',
        statusAfter.includes(String(origModelValue)), String(origModelValue))
    }

    // Regression 4: a configured preset this roster does not have must not make
    // every session unopenable. dsh 0.1.7 stopped discovering
    // `$DSH_HOME/.agent-presets` (the roster became a registry fed by
    // declaration rows), so a stale `DSH_ACP_PRESET` / profile default is a
    // normal upgrade state rather than a crash: a *blank* session composes
    // under a preset the roster does offer and says so on stderr.
    {
      const bogus = 'acp-smoke-no-such-preset'
      const fallbackChild = spawn('dsh', ['--profile', profile], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env, DSH_ACP_PRESET: bogus },
      })
      let fallbackStderr = ''
      let fallbackBuffer = ''
      const fallbackPending = new Map()
      // A 2.x client says it understands `notice` with `session.notices`; the
      // substitution then arrives as a live notice instead of only stderr.
      const fallbackNotifications = []
      const fallbackOrder = []
      fallbackChild.stderr.on('data', (data) => { fallbackStderr += String(data) })
      fallbackChild.stdout.on('data', (data) => {
        fallbackBuffer += String(data)
        const lines = fallbackBuffer.split('\n')
        fallbackBuffer = lines.pop()
        for (const line of lines) {
          if (!line.trim()) continue
          let message
          try {
            message = JSON.parse(line)
          } catch {
            continue
          }
          if (message.id !== undefined && fallbackPending.has(message.id)) {
            fallbackOrder.push({ kind: 'response' })
            fallbackPending.get(message.id)(message)
            fallbackPending.delete(message.id)
            continue
          }
          const params = message.params ?? message
          fallbackNotifications.push(params)
          fallbackOrder.push({ kind: 'notification', sessionUpdate: params.update?.sessionUpdate })
        }
      })
      let fallbackId = 0
      const ask = (method, params) => new Promise((settle) => {
        fallbackId += 1
        fallbackPending.set(fallbackId, settle)
        fallbackChild.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: fallbackId, method, params })}\n`)
      })
      try {
        await new Promise((settle) => setTimeout(settle, 1500))
        const handshake = await ask('initialize', {
          protocolVersion: 1,
          clientCapabilities: { session: { notices: {} } },
        })
        const opened = handshake?.result === undefined
          ? undefined
          : await ask('session/new', { cwd: process.cwd(), mcpServers: [] })
        const presetOption = (opened?.result?.configOptions ?? []).find((option) => option.id === 'agent_preset')
        const offered = (presetOption?.options ?? []).map((option) => String(option.value))
        check('an unknown configured preset still opens a session',
          opened?.result?.sessionId !== undefined,
          opened?.error === undefined ? '' : JSON.stringify(opened.error).slice(0, 160))
        check('that session composes under an offered preset instead',
          offered.includes(String(presetOption?.currentValue)),
          `current=${JSON.stringify(presetOption?.currentValue)} offered=${offered.join(',')}`)
        check('the substitution is reported on stderr',
          fallbackStderr.includes(bogus) && fallbackStderr.includes('composing this session under'),
          JSON.stringify(fallbackStderr.trim().split('\n')[0] ?? ''))
        // The notice is written from a `setImmediate` armed after the response
        // (same ordering rule as available_commands_update), so it lands a tick
        // later than the session/new reply this block just awaited.
        const fallbackWaitFor = async (predicate, timeoutMs = 4000) => {
          const deadline = Date.now() + timeoutMs
          while (Date.now() < deadline) {
            const hit = fallbackNotifications.find(predicate)
            if (hit !== undefined) return hit
            await new Promise((settle) => setTimeout(settle, 50))
          }
          return fallbackNotifications.find(predicate)
        }
        const notice = await fallbackWaitFor((n) => n.update?.sessionUpdate === 'notice')
        check('a notice-advertising client gets the substitution as a notice',
          notice !== undefined, JSON.stringify(fallbackNotifications.map((n) => n.update?.sessionUpdate)))
        check('the notice names both presets and is a warning',
          notice?.update?.severity === 'warning'
          && String(notice?.update?.description ?? '').includes(bogus)
          && String(notice?.update?.description ?? '').includes(String(presetOption?.currentValue)),
          JSON.stringify(notice?.update ?? {}).slice(0, 200))
        check('the notice names the declared preset to add',
          String(notice?.update?.description ?? '').includes('@deepseek-ai/dsh-agent-preset'),
          String(notice?.update?.title ?? ''))
        // Same ordering rule as available_commands_update: a notice for a
        // session id the client has not received yet is unroutable.
        const noticeIdx = fallbackOrder.findIndex((m) => m.sessionUpdate === 'notice')
        const openIdx = fallbackOrder.findIndex((m) => m.kind === 'response')
        check('the notice lands after the session/new response',
          noticeIdx !== -1 && openIdx !== -1 && noticeIdx > openIdx,
          `response@${openIdx} notice@${noticeIdx}`)
        check('the session id the notice names is the opened one',
          notice?.sessionId === opened?.result?.sessionId,
          `${notice?.sessionId} vs ${opened?.result?.sessionId}`)
      } finally {
        fallbackChild.kill()
      }
    }

    // The host's peer gate reports a rejected bundle on stderr and keeps
    // booting; without this check the profile would pass every wire assertion
    // while the bridge's patch layer had been discarded.
    check('no profile bundle was skipped by the host peer gate',
      !/skipping profile bundle/.test(bootStderr),
      bootStderr.split('\n').find((line) => line.includes('skipping profile bundle')) ?? '')

    console.log(failed === 0 ? 'ALL CHECKS PASSED' : `${failed} CHECK(S) FAILED`)
  } finally {
    child.kill()
    spawnSync('rm', ['-rf', path.join(dshHome(), 'profiles', profile)])
  }
  process.exit(failed === 0 ? 0 : 1)
}

main()
