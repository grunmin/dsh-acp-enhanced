#!/usr/bin/env node
/**
 * Unit tests for the quiet-mode policy: level parsing, the suppression table,
 * and the folded per-turn card (title/status/body/truncation).
 *
 * No network, no dsh — quiet.js is pure, so these run anywhere node exists.
 */
import {
  formatElapsed,
  normalizeQuiet,
  parseQuiet,
  QuietAggregator,
  QUIET_DESCRIPTIONS,
  QUIET_LEVELS,
  QUIET_OPTION_DESCRIPTION,
  suppressedByQuiet,
} from '../lib/quiet.js'

let failed = 0
function check(label, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failed += 1
}

// ── level parsing ─────────────────────────────────────────────────────────

check('levels are exactly full/quiet/summary',
  JSON.stringify(QUIET_LEVELS) === JSON.stringify(['full', 'quiet', 'summary']))

check('canonical levels parse to themselves',
  parseQuiet('full') === 'full' && parseQuiet('quiet') === 'quiet' && parseQuiet('summary') === 'summary')

check('aliases stay forgiving, including the old off/default spelling',
  parseQuiet('OFF') === 'full' && parseQuiet('default') === 'full'
  && parseQuiet('silent') === 'quiet' && parseQuiet('compact') === 'summary')

check('an unknown level is rejected, not silently mapped',
  parseQuiet('nope') === undefined && parseQuiet('') === undefined && parseQuiet(undefined) === undefined)

check('normalizeQuiet keeps the fallback for an unknown value',
  normalizeQuiet('nope') === 'full' && normalizeQuiet('nope', 'summary') === 'summary')

check('every level description names the edit trade-off',
  QUIET_LEVELS.every((level) => /edit/i.test(QUIET_DESCRIPTIONS[level])))

check('the option subtitle promises the always-on surfaces',
  /edits/i.test(QUIET_OPTION_DESCRIPTION) && /approvals/i.test(QUIET_OPTION_DESCRIPTION))

// ── suppression table ─────────────────────────────────────────────────────

const thought = { sessionUpdate: 'agent_thought_chunk' }
const call = { sessionUpdate: 'tool_call' }
const update = { sessionUpdate: 'tool_call_update' }
const message = { sessionUpdate: 'agent_message_chunk' }
const usage = { sessionUpdate: 'usage_update' }
const plan = { sessionUpdate: 'plan' }

check('full suppresses nothing',
  [thought, call, update, message, usage, plan].every((u) => !suppressedByQuiet('full', u)))

check('quiet suppresses thinking and both tool-card forms',
  suppressedByQuiet('quiet', thought)
  && suppressedByQuiet('quiet', call)
  && suppressedByQuiet('quiet', update)
  && !suppressedByQuiet('quiet', message)
  && !suppressedByQuiet('quiet', usage)
  && !suppressedByQuiet('quiet', plan))

check('summary suppresses the same baseline (the bridge folds tool calls instead)',
  suppressedByQuiet('summary', thought)
  && suppressedByQuiet('summary', call)
  && suppressedByQuiet('summary', update)
  && !suppressedByQuiet('summary', message))

// ── folded card ───────────────────────────────────────────────────────────

let now = 1_000
const agg = new QuietAggregator('quiet-1', () => now)

const first = agg.call('Read src/index.ts')
check('the first emission creates the card (tool_call, kind other, in_progress)',
  first.sessionUpdate === 'tool_call' && first.kind === 'other' && first.status === 'in_progress')
check('the title counts calls and uses singular for one',
  first.title === 'Working · 1 tool', first.title)
check('the body lists the call',
  first.content[0].content.text === '• Read src/index.ts', first.content[0].content.text)

now = 2_250
const second = agg.result('read', 'completed', 1_250)
check('a later emission patches the same card (tool_call_update)',
  second.sessionUpdate === 'tool_call_update' && second.toolCallId === 'quiet-1')
check('the result line carries the mark, name and elapsed time',
  second.content[0].content.text.includes('✓ read · 1.3s'), second.content[0].content.text)

const third = agg.call('bash ls')
check('the title counts up and pluralises',
  third.title === 'Working · 2 tools', third.title)

const failedUpdate = agg.result('bash', 'failed', 840)
check('a failed call marks its line',
  failedUpdate.content[0].content.text.includes('✗ bash · 840ms'), failedUpdate.content[0].content.text)

const done = agg.finish()
check('turn end settles the card as completed',
  done.status === 'completed' && done.title === 'Worked · 2 tools', `${done.status} ${done.title}`)
check('the card id is stable across every patch',
  new Set([first.toolCallId, second.toolCallId, third.toolCallId, done.toolCallId]).size === 1)

// ── bounded body ──────────────────────────────────────────────────────────

const big = new QuietAggregator('quiet-2', () => 0)
for (let index = 0; index < 60; index += 1) big.call(`tool-${index}`)
const body = big.finish().content[0].content.text
check('a noisy turn keeps only the last 40 lines plus an omission marker',
  body.startsWith('… 20 earlier steps') && body.split('\n').length === 41, body.split('\n')[0])

// ── elapsed formatting ────────────────────────────────────────────────────

check('elapsed formatting is compact',
  formatElapsed(840) === '840ms'
  && formatElapsed(1_250) === '1.3s'
  && formatElapsed(63_000) === '1m 03s'
  && formatElapsed(undefined) === '')

console.log(failed === 0 ? '\nquiet policy: all checks passed' : `\nquiet policy: ${failed} check(s) failed`)
process.exit(failed === 0 ? 0 : 1)
