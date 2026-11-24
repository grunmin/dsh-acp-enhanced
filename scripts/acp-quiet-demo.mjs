#!/usr/bin/env node
/**
 * Quiet-mode ACP demo.
 *
 * Binds a tiny ACP client to `dsh --profile <profile>`, runs the same
 * tool-heavy prompt once per quiet level, captures every `session/update`, and
 * renders a Zed-like side-by-side thread so the levels can be compared without
 * installing the build into an editor.
 *
 * The capture is the real wire (the bridge under test is the profile's linked
 * checkout), so this doubles as an end-to-end check:
 *   full     → thinking chunks + one card per tool call
 *   quiet    → no thinking, no tool cards (approvals only)
 *   summary  → no thinking, one folded card per turn
 *
 * Run: node scripts/acp-quiet-demo.mjs [--profile acp-quiet-demo] [--levels full,quiet,summary]
 * Writes: tmp/quiet-demo/capture-<level>.json, index.html, stderr-<level>.log
 */
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import readline from 'node:readline'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const outDir = path.join(repo, 'tmp', 'quiet-demo')
const workspace = path.join(outDir, 'workspace')
mkdirSync(workspace, { recursive: true })
writeFileSync(path.join(workspace, 'package.json'), JSON.stringify({
  name: 'quiet-demo-workspace',
  version: '1.0.0',
  private: true,
}, null, 2))
writeFileSync(path.join(workspace, 'notes.txt'), 'alpha\nbeta\ngamma\n')

const args = process.argv.slice(2)
const profile = valueOf('--profile') ?? 'acp-quiet-demo'
const levels = (valueOf('--levels') ?? 'full,quiet,summary').split(',').map((level) => level.trim()).filter(Boolean)
const timeoutMs = Number(valueOf('--timeout') ?? 240_000)

const PROMPT = process.env.DEMO_PROMPT ?? [
  'You MUST actually call the tools below, one per step. Do not merely describe them.',
  'Step 1: call the bash tool with the command `printf "alpha\\n"`.',
  'Step 2: call the read tool on notes.txt (first 2 lines).',
  'Step 3: call the bash tool with the command `printf "omega\\n"`.',
  'Only after all three tool calls have returned, reply with exactly: DEMO-DONE',
].join('\n')

function valueOf(flag) {
  const index = args.indexOf(flag)
  return index === -1 ? undefined : args[index + 1]
}

function ensureProfile() {
  const setup = spawnSync('dsh', ['plugin', '--profile', profile, 'add', `link:${repo}`], {
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  if (setup.status !== 0) {
    console.error(String(setup.stderr))
    throw new Error(`could not prepare profile ${profile}`)
  }
}

function rpcSession(level) {
  return new Promise((resolve, reject) => {
    const child = spawn('dsh', ['--profile', profile], {
      cwd: workspace,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, DSH_ACP_QUIET: level, ACP_DEBUG: '1' },
    })
    const pending = new Map()
    const updates = []
    const approvals = []
    let seq = 0
    let stderr = ''
    let settled = false

    const timer = setTimeout(() => {
      finish(new Error(`timeout after ${timeoutMs}ms`))
    }, timeoutMs)

    function finish(error, result) {
      if (settled) return
      settled = true
      clearTimeout(timer)
      child.kill('SIGTERM')
      if (error !== undefined) reject(error)
      else resolve({ ...result, updates, approvals })
    }

    function send(method, params) {
      const id = ++seq
      return new Promise((resolveCall, rejectCall) => {
        pending.set(id, { resolve: resolveCall, reject: rejectCall, method })
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
      })
    }

    child.stderr.on('data', (data) => {
      const text = String(data)
      stderr += text
      if (process.env.DEMO_DEBUG) process.stderr.write(text)
    })

    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      if (!line.trim()) return
      let message
      try { message = JSON.parse(line) } catch { return }
      // Response to one of our calls.
      if (message.id !== undefined && message.method === undefined) {
        const entry = pending.get(message.id)
        if (entry === undefined) return
        pending.delete(message.id)
        if (message.error !== undefined) entry.reject(new Error(`${entry.method}: ${message.error.message}`))
        else entry.resolve(message.result)
        return
      }
      // Request from the agent (permission prompts; fs/terminal are not
      // advertised by this client).
      if (message.method === 'session/request_permission') {
        approvals.push(message.params)
        child.stdin.write(`${JSON.stringify({
          jsonrpc: '2.0',
          id: message.id,
          result: { outcome: { outcome: 'selected', optionId: 'allow-once' } },
        })}\n`)
        return
      }
      if (message.method === 'session/update') {
        updates.push({ at: Date.now(), update: message.params.update })
        return
      }
      if (message.id !== undefined && message.method !== undefined) {
        // Other agent→client requests: answer empty success so a missing
        // capability surfaces as a normal error, not a hung turn.
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, result: {} })}\n`)
      }
    })

    child.on('exit', (code) => {
      if (!settled) finish(new Error(`dsh exited before the prompt settled (code ${code})`))
    })

    ;(async () => {
      try {
        await send('initialize', { protocolVersion: 1, clientCapabilities: {} })
        const created = await send('session/new', { cwd: workspace, mcpServers: [] })
        if (process.env.DEMO_MODE !== undefined) {
          await send('session/set_mode', { sessionId: created.sessionId, modeId: process.env.DEMO_MODE })
        }
        const start = Date.now()
        const promptResult = await send('session/prompt', {
          sessionId: created.sessionId,
          prompt: [{ type: 'text', text: PROMPT }],
        })
        const executed = [...stderr.matchAll(/\[acp-debug\] tool\/call .*? name=([^\s]+)/g)].map((match) => match[1])
        finish(undefined, {
          sessionId: created.sessionId,
          stopReason: promptResult.stopReason,
          elapsedMs: Date.now() - start,
          configOptions: created.configOptions,
          executed,
          stderr,
        })
      } catch (error) {
        finish(error)
      }
    })()
  })
}

// ── rendering ─────────────────────────────────────────────────────────────

function escapeHtml(text) {
  return String(text)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

function contentText(content) {
  if (!Array.isArray(content)) return ''
  return content.map((entry) => {
    if (entry?.type === 'content' && entry.content?.type === 'text') return entry.content.text
    if (entry?.type === 'text') return entry.text
    if (entry?.type === 'diff') return `diff ${entry.path ?? ''}`
    if (entry?.type === 'terminal') return `[terminal ${entry.terminalId ?? ''}]`
    return ''
  }).filter(Boolean).join('\n\n')
}

/** Fold raw updates into thread blocks, the way the editor accumulates them. */
function threadBlocks(updates) {
  const blocks = []
  const toolById = new Map()
  let assistant = ''
  let thought = ''

  const flushAssistant = () => {
    if (assistant.trim().length === 0) { assistant = ''; return }
    blocks.push({ kind: 'assistant', text: assistant })
    assistant = ''
  }
  const flushThought = () => {
    if (thought.trim().length === 0) { thought = ''; return }
    blocks.push({ kind: 'thought', text: thought })
    thought = ''
  }
  const flushText = () => { flushAssistant(); flushThought() }
  const upsertTool = (update) => {
    const existing = toolById.get(update.toolCallId)
    if (existing !== undefined) {
      if (update.title !== undefined) existing.title = update.title
      if (update.status !== undefined) existing.status = update.status
      const body = contentText(update.content)
      if (body.length > 0) existing.body = body
      return
    }
    const block = {
      kind: 'tool',
      id: update.toolCallId,
      title: update.title ?? update.name ?? 'tool',
      status: update.status ?? 'pending',
      body: contentText(update.content),
    }
    toolById.set(update.toolCallId, block)
    blocks.push(block)
  }

  for (const { update } of updates) {
    switch (update.sessionUpdate) {
      case 'agent_message_chunk':
        flushThought()
        assistant += update.content?.text ?? ''
        break
      case 'agent_thought_chunk':
        flushAssistant()
        thought += update.content?.text ?? ''
        break
      case 'tool_call':
        flushText()
        upsertTool(update)
        break
      case 'tool_call_update':
        flushText()
        upsertTool(update)
        break
      default:
        break
    }
  }
  flushText()
  return blocks
}

function renderLevel(level, session) {
  const blocks = threadBlocks(session.updates)
  const counts = {
    updates: session.updates.length,
    tools: blocks.filter((block) => block.kind === 'tool').length,
    thoughts: blocks.filter((block) => block.kind === 'thought').length,
    assistant: blocks.filter((block) => block.kind === 'assistant').length,
    approvals: session.approvals.length,
  }
  const body = blocks.map((block) => {
    if (block.kind === 'assistant') {
      return `<div class="msg assistant"><div class="who">Agent</div><div class="text">${escapeHtml(block.text)}</div></div>`
    }
    if (block.kind === 'thought') {
      return `<details class="thought"><summary>Thinking · ${block.text.length} chars</summary><pre>${escapeHtml(block.text)}</pre></details>`
    }
    const open = block.status === 'failed' ? ' failed' : block.status === 'completed' ? ' done' : ' running'
    return `<details class="tool${open}"><summary><span class="dot"></span><span class="ttl">${escapeHtml(block.title)}</span><span class="status">${escapeHtml(block.status)}</span></summary><pre>${escapeHtml(block.body || '(no detail)')}</pre></details>`
  }).join('\n')

  return `<section class="pane" data-level="${escapeHtml(level)}">
  <header>
    <h2>${escapeHtml(level)}</h2>
    <p class="stats"><b>${session.executed.length}</b> tool call${session.executed.length === 1 ? '' : 's'} executed ·
      <b>${counts.tools}</b> card${counts.tools === 1 ? '' : 's'} shown ·
      <b>${counts.thoughts}</b> thinking block${counts.thoughts === 1 ? '' : 's'} ·
      <b>${counts.updates}</b> wire updates ·
      ${session.elapsedMs}ms</p>
    ${session.executed.length === 0 ? '' : `<p class="stats mono">${escapeHtml(session.executed.join(' · '))}</p>`}
  </header>
  <div class="thread">
    <div class="msg user"><div class="who">You</div><div class="text">${escapeHtml(PROMPT)}</div></div>
    ${body}
    <div class="msg final"><div class="who">Agent</div><div class="text">stop: ${escapeHtml(session.stopReason)}</div></div>
  </div>
</section>`
}

function renderPage(sessions) {
  const panes = Object.entries(sessions).map(([level, session]) => renderLevel(level, session)).join('\n')
  return `<!doctype html>
<html lang="zh"><head><meta charset="utf-8">
<title>dsh-acp-enhanced quiet demo</title>
<style>
  :root { color-scheme: dark; --bg:#1b1d22; --panel:#23262d; --line:#343842; --text:#d7dae0; --muted:#8b929e; --accent:#6ba8ff; --done:#63c58b; --fail:#e06c75; }
  * { box-sizing:border-box; }
  body { margin:0; padding:24px; background:var(--bg); color:var(--text); font:14px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif; }
  h1 { font-size:18px; margin:0 0 4px; }
  .sub { color:var(--muted); margin:0 0 20px; }
  .grid { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:16px; align-items:start; }
  @media (max-width:1100px) { .grid { grid-template-columns:1fr; } }
  .pane { background:var(--panel); border:1px solid var(--line); border-radius:10px; overflow:hidden; }
  .pane header { padding:12px 14px; border-bottom:1px solid var(--line); background:#1f2228; }
  .pane h2 { margin:0; font-size:15px; text-transform:uppercase; letter-spacing:.08em; }
  .pane[data-level="full"] h2 { color:#c9a0ff; }
  .pane[data-level="quiet"] h2 { color:#63c58b; }
  .pane[data-level="summary"] h2 { color:var(--accent); }
  .stats { margin:6px 0 0; color:var(--muted); font-size:12px; }
  .thread { padding:14px; display:flex; flex-direction:column; gap:10px; max-height:70vh; overflow:auto; }
  .msg { border-radius:8px; padding:8px 10px; background:#2a2e36; }
  .msg.user { background:#2b3242; }
  .msg.final { background:transparent; border:1px dashed var(--line); color:var(--muted); }
  .who { font-size:11px; color:var(--muted); text-transform:uppercase; letter-spacing:.06em; margin-bottom:4px; }
  .text { white-space:pre-wrap; overflow-wrap:anywhere; }
  details { border:1px solid var(--line); border-radius:8px; background:#262a31; }
  details summary { cursor:pointer; padding:7px 10px; display:flex; gap:8px; align-items:center; list-style:none; }
  details summary::-webkit-details-marker { display:none; }
  details pre { margin:0; padding:10px; border-top:1px solid var(--line); white-space:pre-wrap; overflow-wrap:anywhere; font:12px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace; color:#c3c8d1; max-height:220px; overflow:auto; }
  details.thought { border-style:dashed; }
  details.thought summary { color:#b9a3e3; font-style:italic; }
  .dot { width:7px; height:7px; border-radius:50%; background:var(--muted); flex:none; }
  details.running .dot { background:var(--accent); animation:pulse 1.2s infinite; }
  details.done .dot { background:var(--done); }
  details.failed .dot { background:var(--fail); }
  .ttl { flex:1; font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:12px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .status { color:var(--muted); font-size:11px; }
  @keyframes pulse { 50% { opacity:.35; } }
  .note { margin-top:18px; color:var(--muted); font-size:12px; }
</style></head>
<body>
<h1>Quiet mode · real ACP wire</h1>
<p class="sub">Same prompt, three levels. Tool cards are collapsed by the client; click one to inspect. The counts above each thread are what the editor has to lay out.</p>
<div class="grid">${panes}</div>
<p class="note">Captured from <code>dsh --profile ${escapeHtml(profile)}</code> with <code>DSH_ACP_QUIET=&lt;level&gt;</code>. Raw updates: <code>tmp/quiet-demo/capture-&lt;level&gt;.json</code>.</p>
</body></html>`
}

// ── main ──────────────────────────────────────────────────────────────────

ensureProfile()
const sessions = {}
for (const level of levels) {
  process.stdout.write(`\n▶ ${level}: running the demo prompt…\n`)
  const session = await rpcSession(level)
  sessions[level] = session
  writeFileSync(path.join(outDir, `capture-${level}.json`), JSON.stringify(session, null, 2))
  writeFileSync(path.join(outDir, `stderr-${level}.log`), session.stderr ?? '')
  const tools = session.updates.filter(({ update }) => update.sessionUpdate === 'tool_call').length
  const thoughts = session.updates.filter(({ update }) => update.sessionUpdate === 'agent_thought_chunk').length
  console.log(`  stop=${session.stopReason} elapsed=${session.elapsedMs}ms tool_calls=${tools} thought_chunks=${thoughts} approvals=${session.approvals.length}`)
}

writeFileSync(path.join(outDir, 'index.html'), renderPage(sessions))
console.log(`\nwrote ${path.join(outDir, 'index.html')}`)
