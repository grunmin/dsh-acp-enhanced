#!/usr/bin/env node
/**
 * Keyless end-to-end checks for the quiet-mode switch surface:
 *   - the profile/env default lands in session/new's `quiet` config option,
 *   - `/quiet <level>` switches the session without a model turn,
 *   - an unknown level reports the accepted set instead of silently falling back,
 *   - `session/set_config_option` accepts the same levels and rebroadcasts.
 *
 * No model call, no API key. Spawns `dsh --profile <profile>`; the profile is
 * created from this checkout on first run.
 */
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import readline from 'node:readline'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const profile = `acp-quiet-switch-${process.pid}`
const setup = spawnSync('dsh', ['plugin', '--profile', profile, 'add', `link:${repo}`], { stdio: ['ignore', 'pipe', 'pipe'] })
if (setup.status !== 0) {
  console.error(String(setup.stderr))
  process.exit(1)
}

let failed = 0
function check(label, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failed += 1
}

function connect(env) {
  const child = spawn('dsh', ['--profile', profile], {
    cwd: process.cwd(),
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, ...env },
  })
  const pending = new Map()
  const notifications = []
  let seq = 0
  let stderr = ''
  child.stderr.on('data', (data) => { stderr += String(data) })
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    if (!line.trim()) return
    let message
    try { message = JSON.parse(line) } catch { return }
    if (message.id !== undefined && message.method === undefined) {
      const entry = pending.get(message.id)
      if (entry === undefined) return
      pending.delete(message.id)
      entry.resolve(message.result)
      return
    }
    if (message.method === 'session/update') notifications.push(message.params.update)
  })
  const call = (method, params) => new Promise((resolve) => {
    const id = ++seq
    pending.set(id, { resolve })
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
  })
  return { child, notifications, call, stderr: () => stderr }
}

const start = Date.now()
const quietOption = (configOptions) => (configOptions ?? []).find((option) => option.id === 'quiet')

async function run(env) {
  const client = connect(env)
  await client.call('initialize', { protocolVersion: 1, clientCapabilities: {} })
  const created = await client.call('session/new', { cwd: process.cwd(), mcpServers: [] })
  return { client, created }
}

try {
  // ── profile default ─────────────────────────────────────────────────────
  {
    const { client, created } = await run({})
    const option = quietOption(created.configOptions)
    check('session/new advertises the quiet option', option !== undefined, option?.id)
    check('the profile default is full', option?.currentValue === 'full', option?.currentValue)

    const first = await client.call('session/prompt', {
      sessionId: created.sessionId,
      prompt: [{ type: 'text', text: '/quiet summary' }],
    })
    check('/quiet switches without a model turn', first.stopReason === 'end_turn')
    const reply = client.notifications
      .filter((update) => update.sessionUpdate === 'agent_message_chunk')
      .map((update) => update.content.text).join('')
    check('/quiet replies with the new level', reply.includes('process display → summary'), reply)
    const broadcast = client.notifications.filter((update) => update.sessionUpdate === 'config_option_update').at(-1)
    check('the switch rebroadcasts config options', quietOption(broadcast?.configOptions)?.currentValue === 'summary',
      quietOption(broadcast?.configOptions)?.currentValue)

    const bad = await client.call('session/prompt', {
      sessionId: created.sessionId,
      prompt: [{ type: 'text', text: '/quiet nope' }],
    })
    const badReply = client.notifications
      .filter((update) => update.sessionUpdate === 'agent_message_chunk')
      .map((update) => update.content.text).at(-1)
    check('an unknown level is refused by name', bad.stopReason === 'end_turn' && badReply.includes('unknown level'), badReply)

    const set = await client.call('session/set_config_option', {
      sessionId: created.sessionId,
      configId: 'quiet',
      value: 'quiet',
    })
    check('set_config_option accepts a quiet level', quietOption(set.configOptions)?.currentValue === 'quiet',
      quietOption(set.configOptions)?.currentValue)
    client.child.kill()
  }

  // ── env default ─────────────────────────────────────────────────────────
  {
    const { client, created } = await run({ DSH_ACP_QUIET: 'summary' })
    check('DSH_ACP_QUIET seeds the session default', quietOption(created.configOptions)?.currentValue === 'summary',
      quietOption(created.configOptions)?.currentValue)
    client.child.kill()
  }

  // ── invalid env keeps off and warns ─────────────────────────────────────
  {
    const { client, created } = await run({ DSH_ACP_QUIET: 'loud' })
    check('an invalid env value falls back to full', quietOption(created.configOptions)?.currentValue === 'full',
      quietOption(created.configOptions)?.currentValue)
    check('the fallback is reported on stderr', client.stderr().includes('ignoring quiet="loud"'), client.stderr().split('\n')[0])
    client.child.kill()
  }
} finally {
  console.log(`\nelapsed ${Date.now() - start}ms`)
  spawnSync('dsh', ['plugin', '--profile', profile, 'remove'], { stdio: 'ignore' })
  console.log(failed === 0 ? 'quiet switch: all checks passed' : `quiet switch: ${failed} check(s) failed`)
  process.exit(failed === 0 ? 0 : 1)
}
