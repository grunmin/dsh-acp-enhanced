/**
 * Per-session process-display memory (`sessionId → quiet level`).
 *
 * The quiet level is an *emission* policy: ACP has no retract, so a level change
 * only changes what the editor has not received yet. The one surface where a
 * later change is still visible is a thread the client rebuilds from
 * `session/load` — history replay applies the record's level — and that record
 * used to be re-created from the profile default on every load. A thread the
 * user had switched to `quiet` therefore came back at `full` and re-rendered
 * the thinking blocks and tool cards the level exists to hide.
 *
 * The fix is a small durable map, following the effort memory's convention: one
 * JSON object next to the profile (`DSH_ACP_PROFILE_DIR`). Keys are bounded so
 * a long-lived profile cannot grow one row per thread forever; the oldest
 * insertion is dropped first. No file configured (the variable is unset) keeps
 * the same behaviour in memory only, which is what a bare `node` harness gets.
 *
 * Pure apart from the injected IO, so the fold, the bound and the failure modes
 * are testable without a profile.
 */
import { readFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { QUIET_LEVELS } from './quiet.js'

/** Bound on remembered threads. A level is one short string; 500 threads cover
 *  a long-lived profile without letting the file grow with the session corpus. */
export const QUIET_MEMORY_LIMIT = 500

const isLevel = (value) => QUIET_LEVELS.includes(value)

export class QuietMemory {
  /**
   * @param file - the JSON file to keep the map in, or undefined for a
   *   process-lifetime map only.
   * @param io - `{ read, write, warn }` overrides (tests inject fakes).
   */
  constructor(file, { read = readFileSync, write = writeFile, warn = console.warn } = {}) {
    this.file = file
    this.read = read
    this.write = write
    this.warn = warn
    this.levels = this.#load()
  }

  /** Load the persisted map, dropping entries this build cannot use. */
  #load() {
    if (this.file === undefined) return {}
    let parsed
    try {
      parsed = JSON.parse(this.read(this.file, 'utf8'))
    } catch (error) {
      // A missing file is the normal first-run state; anything else is worth a
      // line, because the file is the only record of a thread's chosen level.
      if (error?.code !== 'ENOENT') {
        this.warn(`acp-enhanced: quiet memory unreadable (${this.file}): ${String(error)}`)
      }
      return {}
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const levels = {}
    for (const [sessionId, level] of Object.entries(parsed)) {
      if (sessionId.length > 0 && isLevel(level)) levels[sessionId] = level
    }
    return levels
  }

  /** The remembered level for one session, when one was ever chosen. */
  get(sessionId) {
    if (typeof sessionId !== 'string' || sessionId.length === 0) return undefined
    const level = this.levels[sessionId]
    return isLevel(level) ? level : undefined
  }

  /** Remember a session's chosen level and persist the map. Throws on an
   *  unusable value: the bridge parses `/quiet` and the config option first, so
   *  an invalid level here is an integration bug, not user input. */
  set(sessionId, level) {
    if (typeof sessionId !== 'string' || sessionId.length === 0) {
      throw new TypeError('quiet memory needs a non-empty session id')
    }
    if (!isLevel(level)) {
      throw new TypeError(`quiet memory only stores ${QUIET_LEVELS.join(', ')} (got ${String(level)})`)
    }
    if (this.levels[sessionId] === level) return
    // Delete first so a re-set key moves to the newest position; the bound
    // drops by insertion order, and a thread switched again is not "old".
    delete this.levels[sessionId]
    this.levels[sessionId] = level
    const keys = Object.keys(this.levels)
    for (const stale of keys.slice(0, Math.max(0, keys.length - QUIET_MEMORY_LIMIT))) {
      delete this.levels[stale]
    }
    this.#persist()
  }

  /** How many threads are remembered (tests and diagnostics). */
  get size() {
    return Object.keys(this.levels).length
  }

  #persist() {
    if (this.file === undefined) return
    // Fire-and-forget, like the effort memory: a full disk must not fail the
    // turn that switched the level, and the next switch retries the write.
    Promise.resolve()
      .then(() => this.write(this.file, JSON.stringify(this.levels, null, 2)))
      .catch((error) => {
        this.warn(`acp-enhanced: quiet memory write failed (${this.file}): ${String(error)}`)
      })
  }
}
