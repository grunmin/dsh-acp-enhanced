#!/usr/bin/env node
/**
 * Unit tests for `lib/quiet-memory.js`: the per-session level map that makes a
 * reopened thread replay at the level it was last read at.
 *
 * The behaviour worth pinning is not "a key is stored" (a Map does that) but the
 * failure modes a profile file brings: a corrupt or unreadable file must not
 * lose the in-memory choice for the rest of the process, the bound must drop the
 * oldest thread rather than the newest, and a failed write must warn instead of
 * failing the turn that switched the level.
 *
 * No network, no dsh: the IO is injected, so this runs anywhere node exists.
 */
import { QuietMemory, QUIET_MEMORY_LIMIT } from '../lib/quiet-memory.js'

/** Let the fire-and-forget persist settle before asserting on the fake file. */
const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

let failed = 0
function check(label, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failed += 1
}

/** A fake profile file: the map plus the counters a test can assert on. */
function fakeIo(seed) {
  const state = {
    content: seed,
    writes: [],
    warnings: [],
    failWrite: false,
    failRead: undefined,
  }
  return {
    state,
    io: {
      read: (path) => {
        if (state.failRead !== undefined) throw Object.assign(new Error('unreadable'), { code: state.failRead })
        if (state.content === undefined) throw Object.assign(new Error('missing'), { code: 'ENOENT' })
        return state.content
      },
      write: (path, text) => {
        if (state.failWrite) return Promise.reject(new Error('disk full'))
        state.writes.push(text)
        state.content = text
        return Promise.resolve()
      },
      warn: (line) => state.warnings.push(line),
    },
  }
}

// ── round trip ─────────────────────────────────────────────────────────────

{
  const { state, io } = fakeIo(undefined)
  const memory = new QuietMemory('/profile/quiet.json', io)
  check('a first run starts empty', memory.size === 0 && memory.get('s1') === undefined)
  memory.set('s1', 'quiet')
  check('a chosen level reads back', memory.get('s1') === 'quiet')
  await tick()
  check('the first switch writes the map', state.writes.length === 1,
    JSON.stringify(state.writes))
  const reloaded = new QuietMemory('/profile/quiet.json', io)
  check('a restart finds the remembered level', reloaded.get('s1') === 'quiet',
    JSON.stringify(reloaded.levels))
}

// ── the failures a profile file brings ─────────────────────────────────────

{
  const { state, io } = fakeIo('{"s1":"summary","s2":"bogus","bad":7}')
  const memory = new QuietMemory('/profile/quiet.json', io)
  check('stored levels load, unusable entries are dropped',
    memory.get('s1') === 'summary' && memory.get('s2') === undefined && memory.size === 1,
    JSON.stringify(memory.levels))
  check('a readable file does not warn', state.warnings.length === 0, state.warnings.join('; '))
}

{
  const { state, io } = fakeIo('{not json')
  const memory = new QuietMemory('/profile/quiet.json', io)
  check('malformed JSON starts empty and warns once',
    memory.size === 0 && state.warnings.length === 1, state.warnings.join('; '))
  memory.set('s1', 'quiet')
  check('a corrupt file is replaced by the next write', memory.get('s1') === 'quiet')
}

{
  const { state, io } = fakeIo(undefined)
  state.failRead = 'EACCES'
  const memory = new QuietMemory('/profile/quiet.json', io)
  check('an unreadable file warns instead of failing the boot',
    memory.size === 0 && state.warnings.length === 1, state.warnings.join('; '))
}

{
  const { state, io } = fakeIo(undefined)
  const memory = new QuietMemory(undefined, io)
  memory.set('s1', 'summary')
  check('without a profile dir the map stays in memory', memory.get('s1') === 'summary' && state.writes.length === 0)
}

// ── input contract ─────────────────────────────────────────────────────────

{
  const memory = new QuietMemory(undefined, fakeIo(undefined).io)
  let threw = false
  try { memory.set('s1', 'verbose') } catch (error) { threw = error instanceof TypeError }
  check('an unknown level is refused, not stored', threw && memory.get('s1') === undefined)
  threw = false
  try { memory.set('', 'quiet') } catch (error) { threw = error instanceof TypeError }
  check('an empty session id is refused', threw)
  check('get() is total: empty ids and unknown ids read undefined',
    memory.get('') === undefined && memory.get('nope') === undefined && memory.get(undefined) === undefined)
}

// ── the bound ──────────────────────────────────────────────────────────────

{
  const { io } = fakeIo(undefined)
  const memory = new QuietMemory('/profile/quiet.json', io)
  for (let i = 0; i < QUIET_MEMORY_LIMIT + 3; i += 1) memory.set(`s${i}`, 'quiet')
  check('the map stops growing at the bound', memory.size === QUIET_MEMORY_LIMIT, `size=${memory.size}`)
  check('the oldest thread is the one dropped', memory.get('s0') === undefined && memory.get('s2') === undefined)
  check('the newest thread survives', memory.get(`s${QUIET_MEMORY_LIMIT + 2}`) === 'quiet')
}

{
  const { io } = fakeIo(undefined)
  const memory = new QuietMemory('/profile/quiet.json', io)
  memory.set('oldest', 'quiet')
  for (let i = 0; i < QUIET_MEMORY_LIMIT - 1; i += 1) memory.set(`filler${i}`, 'quiet')
  // Switching the oldest thread again makes it newest: the bound must not
  // evict the thread the user just touched.
  memory.set('oldest', 'summary')
  memory.set('newest', 'quiet')
  check('re-setting a thread moves it to the newest position',
    memory.get('oldest') === 'summary' && memory.get('filler0') === undefined,
    JSON.stringify({ oldest: memory.get('oldest'), filler0: memory.get('filler0') }))
}

// ── write policy ───────────────────────────────────────────────────────────

{
  const { state, io } = fakeIo(undefined)
  const memory = new QuietMemory('/profile/quiet.json', io)
  memory.set('s1', 'quiet')
  await tick()
  memory.set('s1', 'quiet')
  await tick()
  check('an unchanged level does not rewrite the file', state.writes.length === 1, `${state.writes.length} writes`)
}

{
  const { state, io } = fakeIo(undefined)
  state.failWrite = true
  const memory = new QuietMemory('/profile/quiet.json', io)
  memory.set('s1', 'quiet')
  await new Promise((resolve) => setTimeout(resolve, 0))
  check('a failed write warns and keeps the in-memory choice',
    memory.get('s1') === 'quiet' && state.warnings.some((line) => line.includes('quiet memory write failed')),
    state.warnings.join('; '))
}

console.log(failed === 0 ? 'ALL CHECKS PASSED' : `${failed} CHECK(S) FAILED`)
process.exit(failed === 0 ? 0 : 1)
