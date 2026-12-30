#!/usr/bin/env node
/**
 * Offline end-to-end check of `waitForSubagents` / `DSH_ACP_WAIT_SUBAGENTS`.
 *
 * A root agent that starts a background subagent and ends its own turn to wait
 * is idle, but the prompt is not done: the harness wakes the root with a
 * settlement notice when the child finishes. `settleAfterQuiescence` holds
 * `session/prompt` open across that wake-up; with the switch off the prompt
 * returns at the first idle, as 0.12.x did.
 *
 * No network, no API key. A local OpenAI-compatible mock plays every model:
 *   root request 1   -> a `subagent` tool call (the child task)
 *   child request    -> held CHILD_DELAY_MS, then a text reply (the child's output)
 *   root request 2   -> "waiting" text, so the root ends its turn and goes idle
 *   root request 3   -> after the settlement notice reaches the root: DONE-MARKER
 * The mock tells the three agents apart by message content (the root's user
 * prompt carries ROOT-PROMPT, the child's carries CHILD-TASK, the notice carries
 * the child's output token) and logs every request.
 *
 * Isolation: a scratch DSH_HOME under the OS temp dir (removed at exit) holds a
 * profile linked to this checkout; every DSH_* variable of the caller is
 * stripped from the spawned CLI, so neither ~/.dsh nor ~/.dsh-acp is touched.
 *
 * Checks, one fresh dsh process per scenario:
 *   1. default config: the prompt response arrives after the DONE-MARKER
 *      agent_message_chunk, stopReason=end_turn, elapsed > the child's delay.
 *   2. DSH_ACP_WAIT_SUBAGENTS=false: the prompt response arrives while the child
 *      is still running (elapsed far below the delay); the follow-up turn then
 *      streams without a prompt.
 *   3. default config + session/cancel while the root is idle and the child still
 *      runs: the held prompt returns cancelled promptly.
 *
 * Usage: node scripts/acp-subagent-wait-test.mjs   (needs a Node the dsh CLI
 * accepts — it uses `import.meta.main`, Node >= 24 — found automatically;
 * pnpm must be reachable for the one-off profile creation).
 *
 * Exits 0 only when every check passes.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CHILD_DELAY_MS = Number(process.env.SUBAGENT_WAIT_TEST_DELAY_MS ?? 6000)
const ROOT_MARK = 'ROOT-PROMPT'
const CHILD_MARK = 'CHILD-TASK'
const CHILD_OUTPUT = 'CHILD-OUTPUT-7731'
const WAIT_TEXT = 'WAITING-FOR-CHILD'
const DONE_TEXT = 'DONE-MARKER'
const PROFILE = 'acp-wait'
const HARD_TIMEOUT_MS = 240_000

let failed = 0
function check(label, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failed += 1
}
const info = (line) => console.log(`INFO  ${line}`)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// ---------------------------------------------------------------- environment

/** The dsh CLI reads `import.meta.main` (Node >= 24); find a Node that has it. */
function nodeBinDir() {
  const candidates = [
    process.env.DSH_NODE_EXECUTABLE,
    process.execPath,
    '/opt/homebrew/bin/node',
    '/usr/local/bin/node',
  ].filter((candidate) => typeof candidate === 'string' && fs.existsSync(candidate))
  for (const candidate of candidates) {
    try {
      const major = Number(execFileSync(candidate, ['-p', 'process.versions.node.split(".")[0]'], { encoding: 'utf8' }))
      if (major >= 24) return path.dirname(candidate)
    } catch {
      // try the next candidate
    }
  }
  return undefined
}

const binDir = nodeBinDir()
if (binDir === undefined) {
  console.log('FAIL  no Node >= 24 found (the dsh CLI needs import.meta.main)')
  process.exit(1)
}
const nvm22 = path.join(os.homedir(), '.nvm/versions/node/v22.16.0/bin')
const PATH = [binDir, fs.existsSync(nvm22) ? nvm22 : undefined, process.env.PATH]
  .filter(Boolean)
  .join(path.delimiter)

const cli = process.argv[2] ?? path.join(repo, 'node_modules/.bin/dsh')
const cliArgs = process.argv.length > 3 ? process.argv.slice(3) : []
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-subagent-wait-e2e-'))

/** A caller's DSH_* variables (DSH_HOME, DSH_PROFILE_DIR, …) must not leak in. */
function cleanEnv(extra = {}) {
  const env = { ...process.env, PATH }
  for (const key of Object.keys(env)) if (key.startsWith('DSH_')) delete env[key]
  return { ...env, DSH_HOME: home, MOCK_API_KEY: 'mock-key', DSH_ACP_PROVIDER: 'mock', DSH_ACP_MODEL: 'mock-1', ...extra }
}

let activeChild
function cleanup() {
  try { activeChild?.kill('SIGKILL') } catch { /* already gone */ }
  if (process.env.KEEP_HOME === '1') return
  try { fs.rmSync(home, { recursive: true, force: true }) } catch { /* best effort */ }
}
process.on('exit', cleanup)
const hardTimer = setTimeout(() => {
  console.log('FAIL  test timed out')
  cleanup()
  process.exit(1)
}, HARD_TIMEOUT_MS)

console.log(`scratch DSH_HOME=${home}`)
const setup = spawnSync(cli, [...cliArgs, 'plugin', '--profile', PROFILE, 'add', `link:${repo}`], {
  env: cleanEnv(),
  encoding: 'utf8',
})
if (setup.status !== 0) {
  console.log(String(setup.stderr || setup.stdout))
  console.log('FAIL  could not create the scratch profile via dsh plugin add')
  process.exit(1)
}

// ------------------------------------------------------------------ mock LLM

const textOf = (message) => {
  const { content } = message
  if (typeof content === 'string') return content
  if (Array.isArray(content)) return content.map((part) => part?.text ?? '').join('\n')
  return ''
}

/** One mock per scenario; `requests` is its wire log. */
async function startMock() {
  const requests = []
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => { raw += chunk })
    req.on('end', () => {
      let body = {}
      try { body = JSON.parse(raw || '{}') } catch { /* leave empty */ }
      const messages = Array.isArray(body.messages) ? body.messages : []
      const users = messages.filter((m) => m.role === 'user').map(textOf)
      const isRoot = users.some((text) => text.includes(ROOT_MARK))
      const isChild = !isRoot && users.some((text) => text.includes(CHILD_MARK))
      const sawOutput = messages.some((m) => textOf(m).includes(CHILD_OUTPUT))
      const sawTool = messages.some((m) => m.role === 'tool')
      const toolNames = (body.tools ?? []).map((tool) => tool.function?.name)

      let who = 'other'
      let step = 'text'
      // The harness also asks the model for a session title (no tools mounted).
      if (toolNames.length === 0) { who = 'aux'; step = 'title' }
      else if (isChild) { who = 'child'; step = 'child-output' }
      else if (isRoot && sawOutput) { who = 'root'; step = 'done' }
      else if (isRoot && sawTool) { who = 'root'; step = 'wait' }
      else if (isRoot) { who = 'root'; step = 'delegate' }
      const entry = { at: Date.now(), who, step, messages: messages.length, roles: messages.map((m) => m.role).join(','), tools: toolNames.length }
      if (process.env.SUBAGENT_WAIT_TEST_DEBUG === '1') console.log('MOCK', JSON.stringify({ ...entry, lastUser: users.at(-1)?.slice(0, 80) }))
      requests.push(entry)

      const sse = (delta, finish) => `data: ${JSON.stringify({ id: 'mock', object: 'chat.completion.chunk', created: 1, model: 'mock-1', choices: [{ index: 0, delta, finish_reason: finish ?? null }] })}\n\n`
      const finishWith = (delta, finish) => {
        res.write(sse(delta, finish))
        res.write(`data: ${JSON.stringify({ id: 'mock', object: 'chat.completion.chunk', created: 1, model: 'mock-1', choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })}\n\n`)
        res.write('data: [DONE]\n\n')
        res.end()
        entry.respondedAt = Date.now()
      }
      const text = (content) => {
        res.write(sse({ role: 'assistant', content }))
        finishWith({}, 'stop')
      }
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })

      if (step === 'delegate') {
        const tool = toolNames.includes('subagent') ? 'subagent' : toolNames.includes('subagent_fork') ? 'subagent_fork' : undefined
        entry.tool = tool
        if (tool === undefined) { text('no subagent tool mounted'); return }
        res.write(sse({
          role: 'assistant',
          tool_calls: [{
            index: 0,
            id: 'call_delegate',
            type: 'function',
            function: {
              name: tool,
              arguments: JSON.stringify({ description: 'wait test child', name: 'wait-child', prompt: `${CHILD_MARK}: reply with a short status line.` }),
            },
          }],
        }))
        finishWith({}, 'tool_calls')
      } else if (step === 'child-output') {
        setTimeout(() => text(CHILD_OUTPUT), CHILD_DELAY_MS)
      } else if (step === 'wait') {
        text(`${WAIT_TEXT} 等待中`)
      } else if (step === 'done') {
        text(`全部完成 ${DONE_TEXT}`)
      } else if (step === 'title') {
        text('Subagent wait test')
      } else {
        text('ok')
      }
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { server, requests, port: server.address().port }
}

function writeProfilePatch(port) {
  fs.writeFileSync(path.join(home, 'profiles', PROFILE, 'cordis.patch.yml'), [
    '- id: llm-pi-ai',
    "  name: '@deepseek-ai/dsh-llm-pi-ai'",
    '  config:',
    '    providers:',
    '      mock:',
    '        apiKeyEnv: MOCK_API_KEY',
    '        api: openai-completions',
    `        baseURL: http://127.0.0.1:${port}/v1`,
    '        models:',
    '          - id: mock-1',
    '            contextWindow: 128000',
    '            maxTokens: 4096',
    '- id: agent-default-model',
    "  name: '@deepseek-ai/dsh-agent-default-model'",
    '  config:',
    '    provider: mock',
    '    model: mock-1',
    '',
  ].join('\n'))
}

// ----------------------------------------------------------------- ACP client

/**
 * Boot one dsh process on the scratch profile and run one delegating prompt.
 * `afterWait(ctx)` runs as soon as the root's "waiting" chunk has arrived —
 * the root is idle and the child still running — and may cancel.
 */
async function runScenario({ name, envExtra = {}, afterWait, tailMs = 0 }) {
  const mock = await startMock()
  writeProfilePatch(mock.port)
  const child = spawn(cli, [...cliArgs, '--profile', PROFILE], {
    env: cleanEnv(envExtra),
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  activeChild = child
  let stderrTail = ''
  child.stderr.on('data', (data) => { stderrTail = (stderrTail + data).slice(-3000) })

  const pending = new Map()
  let seq = 0
  let order = 0
  const events = [] // { order, at, kind, text? } in stdout arrival order
  let waitChunkSeen
  const waitChunk = new Promise((resolve) => { waitChunkSeen = resolve })

  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    if (!line.trim()) return
    let msg
    try { msg = JSON.parse(line) } catch { return }
    if (msg.id !== undefined) {
      if (msg.method === 'session/request_permission') {
        child.stdin.write(JSON.stringify({
          jsonrpc: '2.0', id: msg.id,
          result: { outcome: { outcome: 'selected', optionId: msg.params?.options?.[0]?.optionId } },
        }) + '\n')
        return
      }
      if (msg.method === undefined && pending.has(msg.id)) {
        pending.get(msg.id)(msg)
        pending.delete(msg.id)
      }
      return
    }
    const update = msg.params?.update
    if (update?.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text') {
      const text = update.content.text
      events.push({ order: order += 1, at: Date.now(), kind: 'chunk', text })
      if (text.includes(WAIT_TEXT)) waitChunkSeen()
    }
  })
  const send = (method, params) => new Promise((resolve) => {
    const id = (seq += 1)
    pending.set(id, resolve)
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  })
  const notify = (method, params) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n')

  const result = { name, mock, events, stderr: () => stderrTail }
  try {
    const initialized = await Promise.race([send('initialize', { protocolVersion: 1, clientCapabilities: {} }), sleep(60_000).then(() => undefined)])
    if (initialized?.result === undefined) throw new Error(`initialize failed: ${JSON.stringify(initialized)} ${stderrTail}`)
    const session = await send('session/new', { cwd: os.tmpdir(), mcpServers: [] })
    if (session.result?.sessionId === undefined) throw new Error(`session/new failed: ${JSON.stringify(session.error)} ${stderrTail}`)
    const sessionId = session.result.sessionId
    result.sessionId = sessionId

    const sentAt = Date.now()
    result.sentAt = sentAt
    const prompt = send('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: `${ROOT_MARK}: delegate one task to a subagent, wait for it, then report.` }],
    }).then((response) => {
      result.promptDoneOrder = order += 1
      result.promptDoneAt = Date.now()
      result.response = response
      return response
    })

    if (afterWait !== undefined) {
      await Promise.race([waitChunk, prompt])
      await sleep(400) // let the root settle into idle with the child still running
      result.waitedAt = Date.now()
      await afterWait({ notify, sessionId, result })
    }
    await Promise.race([prompt, sleep(90_000)])
    if (result.response === undefined) throw new Error(`prompt did not settle in 90s ${stderrTail}`)
    if (tailMs > 0) await sleep(tailMs)
  } catch (error) {
    result.error = error instanceof Error ? error.message : String(error)
  } finally {
    child.kill('SIGKILL')
    activeChild = undefined
    mock.server.closeAllConnections?.()
    mock.server.close()
  }
  return result
}

const firstChunk = (events, needle) => events.find((event) => event.text?.includes(needle))
const steps = (mock) => mock.requests.map((entry) => `${entry.who}:${entry.step}`).join(' ')

// ------------------------------------------------------------------ scenarios

console.log(`\n== 1. default config (waitForSubagents on), child delay ${CHILD_DELAY_MS}ms`)
{
  const run = await runScenario({ name: 'default' })
  if (run.error) check('scenario 1 ran', false, run.error)
  else {
    const elapsed = run.promptDoneAt - run.sentAt
    const wait = firstChunk(run.events, WAIT_TEXT)
    const done = firstChunk(run.events, DONE_TEXT)
    info(`request sequence: ${steps(run.mock)}`)
    const order = ['root:delegate', 'root:wait', 'child:child-output', 'root:done'].map((s) => steps(run.mock).split(' ').indexOf(s))
    check('mock saw root delegate, root wait, child, root done in that order', order.every((i, n) => i >= 0 && (n === 0 || i > order[n - 1])), steps(run.mock))
    check('root "waiting" chunk arrived before the child finished', wait !== undefined && wait.at < (run.mock.requests.find((r) => r.who === 'child')?.respondedAt ?? Infinity), wait ? 'waiting chunk seen' : 'no waiting chunk')
    check('DONE-MARKER chunk reached the client', done !== undefined)
    check('prompt response arrived AFTER the DONE-MARKER chunk', done !== undefined && run.promptDoneOrder > done.order, `chunk order=${done?.order} response order=${run.promptDoneOrder}`)
    check('stopReason is end_turn', run.response?.result?.stopReason === 'end_turn', JSON.stringify(run.response?.result ?? run.response?.error))
    check(`prompt took longer than the child delay (${CHILD_DELAY_MS}ms)`, elapsed > CHILD_DELAY_MS, `elapsed=${elapsed}ms`)
  }
}

console.log(`\n== 2. DSH_ACP_WAIT_SUBAGENTS=false`)
{
  // The follow-up turn has no prompt to ride on; tailMs lets it land after the response.
  const run = await runScenario({
    name: 'wait-off',
    envExtra: { DSH_ACP_WAIT_SUBAGENTS: 'false' },
    tailMs: CHILD_DELAY_MS + 6000,
  })
  if (run.error) check('scenario 2 ran', false, run.error)
  else {
    const elapsed = run.promptDoneAt - run.sentAt
    const wait = firstChunk(run.events, WAIT_TEXT)
    const done = firstChunk(run.events, DONE_TEXT)
    info(`request sequence: ${steps(run.mock)}`)
    check(`prompt returned before the child finished (elapsed ${elapsed}ms << delay ${CHILD_DELAY_MS}ms)`, elapsed < CHILD_DELAY_MS * 0.5, `elapsed=${elapsed}ms`)
    check('stopReason is end_turn', run.response?.result?.stopReason === 'end_turn', JSON.stringify(run.response?.result ?? run.response?.error))
    check('response arrived after the root "waiting" chunk', wait !== undefined && run.promptDoneOrder > wait.order)
    check('DONE-MARKER chunk arrived AFTER the prompt response (legacy behaviour: follow-up turn without a prompt)', done !== undefined && done.order > run.promptDoneOrder, done ? `chunk order=${done.order} response order=${run.promptDoneOrder}` : 'never arrived')
  }
}

console.log(`\n== 3. default config + session/cancel while the root is idle and the child runs`)
{
  let cancelAt
  const run = await runScenario({
    name: 'cancel',
    afterWait: async ({ notify, sessionId }) => {
      cancelAt = Date.now()
      notify('session/cancel', { sessionId })
    },
    tailMs: CHILD_DELAY_MS + 4000,
  })
  if (run.error) check('scenario 3 ran', false, run.error)
  else {
    const sinceCancel = run.promptDoneAt - cancelAt
    check('the held prompt returned stopReason=cancelled', run.response?.result?.stopReason === 'cancelled', JSON.stringify(run.response?.result ?? run.response?.error))
    check('it returned promptly after the cancel', sinceCancel >= 0 && sinceCancel < 3000, `${sinceCancel}ms after cancel; total ${run.promptDoneAt - run.sentAt}ms < delay ${CHILD_DELAY_MS}ms`)
    check('the prompt returned before the child finished', run.promptDoneAt < (run.mock.requests.find((r) => r.who === 'child')?.respondedAt ?? Infinity), `promptDone=${run.promptDoneAt - run.sentAt}ms after send`)
    const done = firstChunk(run.events, DONE_TEXT)
    info(`request sequence: ${steps(run.mock)}`)
    info(done === undefined
      ? 'after the cancel the child finished but no further root turn streamed DONE-MARKER'
      : `after the cancel the child's settlement still woke the root and streamed DONE-MARKER (chunk order ${done.order} > response order ${run.promptDoneOrder})`)
  }
}

clearTimeout(hardTimer)
console.log(failed === 0 ? '\nALL SUBAGENT-WAIT CHECKS PASSED' : `\n${failed} CHECK(S) FAILED`)
process.exit(failed === 0 ? 0 : 1)