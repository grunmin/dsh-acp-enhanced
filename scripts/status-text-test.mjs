#!/usr/bin/env node
/**
 * Unit tests for the /status readout in lib/codec.js: humanCount,
 * formatDuration, contextBar, usageTotalsFrom, statusLines.
 *
 * The readout is the first place a wrong route or a fake ratio is visible, so
 * the formatting rules are pinned here: k/M token units, duration units, the
 * context bar's clamping, cumulative usage folded from `assistant/message`
 * records only (the stream's live `usage` chunk reports the same sample), and
 * `—` rows for facts a session has not produced yet. No network, no dsh.
 */
import { contextBar, formatDuration, humanCount, statusLines, usageTotalsFrom } from '../lib/codec.js'

let failed = 0
function check(label, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failed += 1
}

// ── humanCount: k/M units ──────────────────────────────────────────────────

check('humanCount(0) → 0', humanCount(0) === '0')
check('humanCount(950) → 950 (exact below 1k)', humanCount(950) === '950')
check('humanCount(1000) → 1.0k', humanCount(1000) === '1.0k')
check('humanCount(12345) → 12.3k', humanCount(12345) === '12.3k')
check('humanCount(99949) → 99.9k (one decimal below 100k)', humanCount(99949) === '99.9k')
check('humanCount(200000) → 200k (whole k)', humanCount(200000) === '200k')
check('humanCount(999999) → 999k (no rounding to 1000k)', humanCount(999999) === '999k')
check('humanCount(1000000) → 1.00M', humanCount(1000000) === '1.00M')
check('humanCount(1234567) → 1.23M', humanCount(1234567) === '1.23M')
check('humanCount(400000) → 400k (a 400k window reads compactly)', humanCount(400000) === '400k')
check('humanCount(-5) → 0 (clamped)', humanCount(-5) === '0')
check('humanCount(Number.NaN) → 0 (clamped)', humanCount(Number.NaN) === '0')

// ── formatDuration ─────────────────────────────────────────────────────────

check('formatDuration(450) → 450ms', formatDuration(450) === '450ms')
check('formatDuration(3100) → 3.1s', formatDuration(3100) === '3.1s')
check('formatDuration(130000) → 2m10s', formatDuration(130000) === '2m10s')
check('formatDuration(3723000) → 1h02m', formatDuration(3723000) === '1h02m')
check('formatDuration(0) → 0ms', formatDuration(0) === '0ms')

// ── contextBar ─────────────────────────────────────────────────────────────

check('contextBar half → 10 filled', contextBar(50, 100) === `${'█'.repeat(10)}${'░'.repeat(10)}`)
check('contextBar empty → all cells empty', contextBar(0, 100) === '░'.repeat(20))
check('contextBar over pressure clamps to full', contextBar(500, 100) === '█'.repeat(20))
check('contextBar unknown window → all cells empty', contextBar(50, undefined) === '░'.repeat(20))

// ── usageTotalsFrom: fold the committed per-step records ───────────────────

const events = [
  { type: 'turn/start', data: { turn: 1 } },
  {
    type: 'assistant/message',
    data: {
      usage: { inputTokens: 1000, cacheReadTokens: 500, cacheWriteTokens: 100, outputTokens: 200, reasoningTokens: 50 },
    },
  },
  { type: 'assistant/attempt', data: { stream: [] } },
  {
    type: 'assistant/message',
    data: {
      usage: { inputTokens: 2000, cacheReadTokens: 1500, outputTokens: 300 },
    },
  },
  { type: 'assistant/message', data: {} },
  { type: 'turn/end', data: { turn: 1, reason: { kind: 'end' } } },
]
const totals = usageTotalsFrom(events)
check('totals sum every message usage', totals.inputTokens === 3000 && totals.outputTokens === 500
  && totals.cacheReadTokens === 2000 && totals.cacheWriteTokens === 100 && totals.reasoningTokens === 50,
JSON.stringify(totals))
check('totals count only usage-bearing steps', totals.steps === 2, `steps=${totals.steps}`)
check('empty log → zero totals with no steps', usageTotalsFrom([]).steps === 0)
check('missing optional fields default to 0', usageTotalsFrom([
  { type: 'assistant/message', data: { usage: { inputTokens: 7, outputTokens: 9 } } },
]).reasoningTokens === 0)

// ── statusLines: the readout ───────────────────────────────────────────────

const full = statusLines({
  route: { provider: 'xiaomi-mimo', model: 'mimo-v2.6-pro', reasoningEffort: 'high' },
  preset: 'standard-flash',
  quiet: 'summary',
  turnCount: 12,
  toolStats: { count: 34, totalMs: 130000 },
  contextWindow: 400000,
  last: {
    used: 128400,
    meta: {
      turn: 3,
      inputTokens: 12300,
      outputTokens: 2100,
      reasoningTokens: 900,
      cacheReadTokens: 8100,
      cacheHitRate: 66.67,
      tps: 42.7,
      elapsedMs: 3100,
    },
  },
  totals: {
    steps: 15,
    inputTokens: 1_200_000,
    cacheReadTokens: 900_000,
    cacheWriteTokens: 12_000,
    outputTokens: 98_200,
    reasoningTokens: 41_200,
  },
})
const text = full.join('\n')
check('route row names provider/model and effort',
  text.includes('route      xiaomi-mimo/mimo-v2.6-pro · effort high'), text.split('\n')[0])
check('preset row carries the quiet level',
  text.includes('preset     standard-flash · quiet summary'))
check('turns and tools rows read as counts and duration',
  text.includes('turns      12') && text.includes('tools      34 calls · 2m10s total'))
check('context row shows the bar, k/M units and a percentage',
  text.includes(`[${contextBar(128400, 400000)}] 128k/400k · 32.1%`), full[4])
check('tokens row shows cumulative consumption in k/M',
  text.includes('tokens     in 1.20M · out 98.2k · reasoning 41.2k · cache read 900k'), full[5])
check('latest row shows the last sample breakdown',
  text.includes('latest     turn 3 · in 12.3k · out 2.1k · reasoning 900 · cache read 8.1k'), full[6])
check('speed row shows tok/s, cache hit and step time',
  text.includes('speed      42.7 tok/s · cache hit 66.67% · step 3.1s'), full[7])

const fresh = statusLines({
  route: { provider: 'p', model: 'm' },
  preset: undefined,
  quiet: 'full',
  turnCount: 0,
  toolStats: { count: 0, totalMs: 0 },
  contextWindow: undefined,
  last: undefined,
  totals: { steps: 0 },
}).join('\n')
check('a fresh session keeps the identity rows',
  fresh.includes('route      p/m') && fresh.includes('preset     host · quiet full') && fresh.includes('turns      0'))
check('a fresh session reads unknown telemetry as —',
  fresh.includes('tools      —') && fresh.includes('context    —')
  && fresh.includes('tokens     —') && fresh.includes('latest     —') && fresh.includes('speed      —'))

const noWindow = statusLines({
  route: { provider: 'p', model: 'm' },
  turnCount: 1,
  toolStats: { count: 0, totalMs: 0 },
  contextWindow: undefined,
  last: { used: 34200, meta: { inputTokens: 1, outputTokens: 2, reasoningTokens: 0, cacheReadTokens: 0 } },
  totals: { steps: 1, inputTokens: 1, outputTokens: 2, reasoningTokens: 0, cacheReadTokens: 0 },
}).join('\n')
check('a route with no declared window never invents a ratio',
  noWindow.includes('context    34.2k used · window unreported'), noWindow)
check('a zero-speed sample drops the tok/s segment instead of showing 0',
  noWindow.includes('speed      cache hit 0%'), noWindow)

process.exit(failed === 0 ? 0 : 1)
