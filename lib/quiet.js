/**
 * Quiet-mode policy for the ACP bridge.
 *
 * ACP has no "collapse/delete this tool card" primitive: an update that reached
 * the editor stays in the thread, and the client owns the layout. Quiet mode is
 * therefore an *emission* policy — it decides which process updates are sent at
 * all, and (at the `summary` level) folds a turn's tool calls into one collapsed
 * card. Kept pure so the wire rules are testable without booting dsh.
 *
 * Levels:
 * - `full`    — today's behaviour: thinking blocks and every tool card.
 * - `quiet`   — no thinking chunks, no per-call tool cards. A tool call that
 *               needs approval still appears (the editor must render the
 *               permission prompt with its subject).
 * - `summary` — same as `quiet`, but each turn gets one folded card
 *               (`Working · N tools`) whose body lists the calls; expand to
 *               inspect, keep it collapsed to read the conversation.
 */

/** Accepted wire/config values, in display order. */
export const QUIET_LEVELS = ['full', 'quiet', 'summary']

/** Human-facing one-liners for the config option / slash command help. They
 *  name the trade-off, because the editor cannot show a suppressed row again
 *  without a replay. */
export const QUIET_DESCRIPTIONS = {
  full: 'Thinking plus every tool card (edits, terminal, todo, goal, subagents).',
  quiet: 'No thinking or tool cards. Edits still apply; approvals/forms still show. Terminal output, todo and goal cards hidden.',
  summary: 'One folded card per turn with its call list; todo/goal show as one line. Edits still apply; approvals/forms still show.',
}

/** The config option's own subtitle, shown above the level list. */
export const QUIET_OPTION_DESCRIPTION = 'How much process this thread shows. Edits, approvals and forms keep working at every level.'

/** Dropdown labels: the wire values stay lowercase, the editor reads these. */
export const QUIET_LABELS = {
  full: 'Full',
  quiet: 'Quiet',
  summary: 'Summary',
}

/**
 * Parse one quiet value. Aliases keep hand-typed config and slash arguments
 * forgiving; an unrecognized value returns `undefined` so callers can reject it
 * instead of silently falling back.
 *
 * @param {unknown} value
 * @returns {'full' | 'quiet' | 'summary' | undefined}
 */
export function parseQuiet(value) {
  if (typeof value !== 'string') return undefined
  const normalized = value.trim().toLowerCase()
  if (normalized.length === 0) return undefined
  if (['full', 'off', 'default', 'normal', 'false', '0', 'none'].includes(normalized)) return 'full'
  if (['quiet', 'silent', 'hide', 'tools-off'].includes(normalized)) return 'quiet'
  if (['summary', 'compact', 'aggregate', 'fold', 'folded'].includes(normalized)) return 'summary'
  return undefined
}

/** Lenient variant for boot-time configuration: invalid input keeps the fallback. */
export function normalizeQuiet(value, fallback = 'full') {
  return parseQuiet(value) ?? fallback
}

/**
 * Whether a wire update is suppressed at one level.
 *
 * Approval cards are handled by the bridge outside this predicate: a tool call
 * that is waiting for permission is always visible, because the editor renders
 * the permission prompt from that card.
 *
 * @param {string} mode
 * @param {{ sessionUpdate?: string } | undefined} update
 */
export function suppressedByQuiet(mode, update) {
  if (mode === 'full' || update === undefined) return false
  switch (update.sessionUpdate) {
    case 'agent_thought_chunk':
      return true
    case 'tool_call':
    case 'tool_call_update':
      return true
    default:
      return false
  }
}

/** `1.2s` / `840ms` / `1m 03s` — compact enough for a card body line. */
export function formatElapsed(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return ''
  if (ms < 1000) return `${Math.max(1, Math.round(ms))}ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`
  const minutes = Math.floor(ms / 60_000)
  const seconds = Math.round((ms % 60_000) / 1000)
  return `${minutes}m ${String(seconds).padStart(2, '0')}s`
}

const MAX_BODY_LINES = 40

/**
 * One turn's folded tool card. The first emission is a `tool_call` (which
 * creates the card); every later emission is a `tool_call_update` patching the
 * same id. Zed keeps the card collapsed unless the user expands it, so a noisy
 * turn costs one row instead of N.
 */
export class QuietAggregator {
  constructor(id, now = () => Date.now()) {
    this.id = id
    this.now = now
    this.count = 0
    this.lines = []
    this.emitted = false
    this.startedAt = now()
  }

  /** Record a started call; returns the update that creates/patches the card. */
  call(title) {
    this.count += 1
    this.lines.push(`• ${typeof title === 'string' && title.trim().length > 0 ? title.trim() : 'tool'}`)
    return this.update('in_progress')
  }

  /** Record a finished call; returns the update that patches the card. */
  result(name, status, elapsedMs) {
    const mark = status === 'failed' ? '✗' : '✓'
    const label = typeof name === 'string' && name.length > 0 ? name : 'tool'
    const elapsed = formatElapsed(elapsedMs)
    this.lines.push(`${mark} ${label}${elapsed.length > 0 ? ` · ${elapsed}` : ''}`)
    return this.update('in_progress')
  }

  /** Close the card at turn end. */
  finish() {
    return this.update('completed')
  }

  update(status) {
    const first = !this.emitted
    this.emitted = true
    const noun = this.count === 1 ? 'tool' : 'tools'
    const title = `${status === 'completed' ? 'Worked' : 'Working'} · ${this.count} ${noun}`
    return {
      sessionUpdate: first ? 'tool_call' : 'tool_call_update',
      toolCallId: this.id,
      title,
      ...first ? { kind: 'other', status } : { status },
      content: [{ type: 'content', content: { type: 'text', text: this.body() } }],
      _meta: { quiet: 'summary', tools: this.count },
    }
  }

  body() {
    if (this.lines.length <= MAX_BODY_LINES) return this.lines.join('\n')
    const omitted = this.lines.length - MAX_BODY_LINES
    return [`… ${omitted} earlier steps`, ...this.lines.slice(-MAX_BODY_LINES)].join('\n')
  }
}
