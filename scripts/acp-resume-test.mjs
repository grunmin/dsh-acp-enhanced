#!/usr/bin/env node
/**
 * End-to-end ACP test for session resume (`session/load`).
 *
 * Two bridge processes:
 *   Part 1 — creates a session, prompts it (history persists), prints the
 *            session id to a temp file, exits.
 *   Part 2 — loads that session via `session/load` and verifies the history
 *            is replayed to the client as user/assistant message chunks, then
 *            sends a follow-up prompt on the resumed agent.
 *
 * Run: node scripts/acp-resume-test.mjs   (needs the acp-enhanced profile)
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable, Writable } from 'node:stream'
import { ndJsonStream } from '@agentclientprotocol/sdk/unstable'
import { connectClient } from './lib/acp-client-adapter.mjs'

const [cmd = 'dsh', ...rest] = process.argv.slice(2)
const args = rest.length > 0 ? rest : ['--profile', 'acp-enhanced']
const workdir = mkdtempSync(join(tmpdir(), 'acp-resume-'))
const sidFile = join(workdir, 'sid.txt')

let failed = 0
function check(label, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failed += 1
}

function spawnBridge() {
  const child = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'inherit'] })
  const stream = ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout))
  return { child, conn: connectClient(client(), stream, { name: 'acp-resume-test' }) }
}

const client = () => ({
  async sessionUpdate(params) {
    const kind = params?.update?.sessionUpdate
    if (kind === 'user_message_chunk' || kind === 'agent_message_chunk' || kind === 'agent_thought_chunk') {
      history.push({
        kind,
        text: params.update.content?.text ?? '',
      })
    }
    if (kind === 'tool_call') history.push({ kind, name: params.update.title })
    if (kind === 'tool_call_update') history.push({ kind, status: params.update.status })
    // Context-ring telemetry. `size` is the model's context window and must
    // survive a resume: the harness logs `request/context` once and does not
    // re-emit it for an unchanged route, so the ring denominator is the one
    // thing a resumed-session regression silently collapses into `used`.
    if (kind === 'usage_update') {
      usage.push({ used: params.update.used, size: params.update.size })
    }
  },
})

const history = []
const usage = []
/** Last usage sample of part 1, compared with part 2's (ring denominator). */
let freshUsage
let conn
try {
  // ── Part 1: create + prompt (persist) ────────────────────────────────────
  {
    const { child, conn: c } = spawnBridge()
    conn = c
    await c.initialize({
      protocolVersion: 1,
      clientInfo: { name: 'acp-resume-test', version: '0.1.0' },
      clientCapabilities: { session: { configOptions: { boolean: {} } } },
    })
    const created = await c.newSession({ cwd: process.cwd(), mcpServers: [] })
    const sessionId = created.sessionId
    check('part1 session/new ok', typeof sessionId === 'string' && sessionId.length > 0)
    const p1 = await c.prompt({
      sessionId,
      prompt: [{ type: 'text', text: '只回复三个字：你好呀' }],
    })
    check('part1 prompt settles', p1.stopReason === 'end_turn', p1.stopReason)
    // The denominator the resumed turn must reproduce. A route that declares no
    // capacity reports `size === used` here too, which the assertion below
    // treats as "nothing to preserve".
    freshUsage = usage[usage.length - 1]
    // Switch the permission preset through the ACP mode surface. The declared
    // public write path (`permissionPresets.set()`) appends the selection and
    // writes BOTH knobs — sandbox mode and approval policy — so the fold on a
    // later resume must land back on this exact preset (asserted in part 2).
    await c.setSessionMode({ sessionId, modeId: 'danger-full-access' })
    check('part1 session/set_mode switches the permission preset', true)
    writeFileSync(sidFile, sessionId, 'utf8')
    child.kill('SIGTERM')
    await new Promise((r) => setTimeout(r, 800)) // let persistence flush
  }

  // ── Part 2: load the persisted session ───────────────────────────────────
  const sid = readFileSync(sidFile, 'utf8')
  history.length = 0
  usage.length = 0
  const { child, conn: c2 } = spawnBridge()
  conn = c2
  const init = await c2.initialize({
    protocolVersion: 1,
    clientInfo: { name: 'acp-resume-test', version: '0.1.0' },
    clientCapabilities: { session: { configOptions: { boolean: {} } } },
  })
  check('agent advertises loadSession', init.agentCapabilities?.loadSession === true,
    JSON.stringify(init.agentCapabilities?.loadSession))
  check('agent advertises session/list, session/close and session/resume',
    init.agentCapabilities?.sessionCapabilities?.list !== undefined
      && init.agentCapabilities?.sessionCapabilities?.close !== undefined
      && init.agentCapabilities?.sessionCapabilities?.resume !== undefined,
    JSON.stringify(init.agentCapabilities?.sessionCapabilities))
  const deleteAdvertised = init.agentCapabilities?.sessionCapabilities?.delete !== undefined
  const loaded = await c2.loadSession({ sessionId: sid, cwd: process.cwd(), mcpServers: [] })
  check('session/load returns config', Array.isArray(loaded.configOptions) && loaded.configOptions.length >= 2,
    JSON.stringify((loaded.configOptions ?? []).map((o) => o.id)))
  // `permission.current(session)` folds the persisted knob events: resolving to
  // the preset (rather than `custom`) proves the mode switch wrote a durable
  // sandbox mode AND approval policy, not just one of them.
  check('the permission preset survives a resume (both knobs are durable)',
    loaded.modes?.currentModeId === 'danger-full-access',
    `currentModeId=${JSON.stringify(loaded.modes?.currentModeId)}`)
  const reloadedPreset = (loaded.configOptions ?? []).find((o) => o.id === 'permission_preset')
  check('the config option agrees with the resumed mode',
    String(reloadedPreset?.currentValue) === 'danger-full-access',
    JSON.stringify(reloadedPreset?.currentValue))
  await c2.setSessionMode({ sessionId: sid, modeId: 'workspace-write' })
  // The loaded session already has history, so agent_preset must be locked:
  // only the running preset is advertised (ACP has no per-option disabled
  // state; the editor shows the current mode without offering a switch).
  const presetOption = (loaded.configOptions ?? []).find((o) => o.id === 'agent_preset')
  check('agent_preset is locked to the running preset after history exists',
    presetOption !== undefined && presetOption.options?.length === 1
      && presetOption.currentValue === presetOption.options[0].value,
    JSON.stringify(presetOption))
  await new Promise((r) => setTimeout(r, 500)) // let replay notifications drain
  const userChunks = history.filter((h) => h.kind === 'user_message_chunk')
  const agentChunks = history.filter((h) => h.kind === 'agent_message_chunk')
  check('history replays a user message', userChunks.length >= 1,
    JSON.stringify(userChunks.map((h) => h.text)))
  check('history replays the assistant reply', agentChunks.some((h) => h.text.includes('你好')),
    JSON.stringify(agentChunks.map((h) => h.text)))
  // Ordering regression guard: a committed message carries its reasoning before
  // the text it produced, so a correct replay emits the thinking chunk first.
  // Emitting text first left the thinking block below its reply — and on the
  // session's final message that parked a think block at the end of the thread.
  const lastIndexOfKind = (kind) => history.map((h) => h.kind).lastIndexOf(kind)
  const lastThought = lastIndexOfKind('agent_thought_chunk')
  const lastReply = lastIndexOfKind('agent_message_chunk')
  check('replayed reasoning precedes its reply (no think block lands after the last reply)',
    lastThought === -1 || (lastReply !== -1 && lastThought < lastReply),
    `lastThought=${lastThought} lastReply=${lastReply}`)

  // follow-up prompt on the resumed agent
  const p2 = await c2.prompt({
    sessionId: sid,
    prompt: [{ type: 'text', text: '接着说一句话' }],
  })
  check('resumed agent accepts a follow-up', p2.stopReason === 'end_turn', p2.stopReason)
  // Regression guard for the pinned context ring: the harness does not re-emit
  // `request/context` for an unchanged route, so a bridge that only watches the
  // live event resumes with no capacity and reports `size === used` (100%).
  // A route whose adapter declares no window has no denominator to lose, so
  // that run cannot exercise the regression — say so rather than bank a pass.
  const resumedUsage = usage[usage.length - 1]
  if (freshUsage === undefined || resumedUsage === undefined || freshUsage.size === freshUsage.used) {
    console.log('NOTE  the routed model declares no context window; the ring-denominator check is vacuous this run'
      + ` (fresh used=${freshUsage?.used} size=${freshUsage?.size}, resumed used=${resumedUsage?.used} size=${resumedUsage?.size})`)
  } else {
    check('resumed usage keeps the fresh turn\'s context window (ring denominator survives)',
      resumedUsage.size === freshUsage.size,
      `fresh used=${freshUsage.used} size=${freshUsage.size}; resumed used=${resumedUsage.used} size=${resumedUsage.size}`)
  }

  // ── session/list and conditional session/delete ───────────────────────────
  const listed = await c2.listSessions({ cwd: process.cwd() })
  const entry = (listed.sessions ?? []).find((s) => s.sessionId === sid)
  check('session/list returns the persisted session', entry !== undefined,
    JSON.stringify((listed.sessions ?? []).map((s) => ({ id: s.sessionId, title: s.title, cwd: s.cwd }))))
  check('listed session carries a title and cwd', typeof entry?.title === 'string' && entry.title.length > 0 && entry.cwd === process.cwd(),
    JSON.stringify(entry))
  if (deleteAdvertised) {
    const deleted = await c2.deleteSession({ sessionId: sid })
    check('session/delete removes the persisted session',
      deleted !== null && typeof deleted === 'object' && Object.keys(deleted).length === 0,
      JSON.stringify(deleted))
    const after = await c2.listSessions({ cwd: process.cwd() })
    check('session/list omits the deleted session',
      !(after.sessions ?? []).some((s) => s.sessionId === sid),
      JSON.stringify((after.sessions ?? []).map((s) => s.sessionId)))
    const again = await c2.deleteSession({ sessionId: sid })
    check('session/delete is idempotent for an absent session',
      again !== null && typeof again === 'object' && Object.keys(again).length === 0,
      JSON.stringify(again))
  } else {
    const after = await c2.listSessions({ cwd: process.cwd() })
    check('session/list is unchanged without session/delete',
      (after.sessions ?? []).length === (listed.sessions ?? []).length
        && (after.sessions ?? []).some((s) => s.sessionId === sid),
      JSON.stringify((after.sessions ?? []).map((s) => s.sessionId)))
  }

  child.kill('SIGTERM')
  await new Promise((r) => setTimeout(r, 500))

  console.log(failed === 0 ? '\nALL RESUME CHECKS PASSED' : `\n${failed} CHECK(S) FAILED`)
} catch (error) {
  console.error('\nFATAL:', error.message)
  failed += 1
  console.log(`\n${failed} CHECK(S) FAILED`)
} finally {
  try { rmSync(workdir, { recursive: true, force: true }) } catch { /* ignore */ }
  process.exit(failed === 0 ? 0 : 1)
}
