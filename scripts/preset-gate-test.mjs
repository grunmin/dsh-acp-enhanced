#!/usr/bin/env node
/**
 * Unit test for the version gates inside `cordis.patch.yml`.
 *
 * The gates are `!!js` expressions the loader evaluates `with (ctx)`, so nothing
 * in the normal test suite ever runs them — a boot proves the value *one* line
 * computes, on the machine that happens to boot it. That is exactly how the
 * 0.2.2 break shipped: `@deepseek-ai/dsh-tool-subagent-control` dropped its
 * `./list-agents` subpath export at 0.2.2-alpha.2, the row that names it stayed
 * on, and the first symptom was a `session/new` answering `-32603` on the line
 * `latest` already pointed at.
 *
 * This test pins the *semantics* instead: each gate is extracted from the patch,
 * evaluated against a fake `profileContext` for every declared line, and
 * compared with what the line actually ships.
 *
 * No network, no dsh, no `semver` — the versions are literals because they are
 * the claim, not an input.
 */
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoDir = join(dirname(fileURLToPath(import.meta.url)), '..')
const patch = readFileSync(join(repoDir, 'cordis.patch.yml'), 'utf8')

let failed = 0
function check(label, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failed += 1
}

/**
 * Pull one anchored `!!js` block out of the patch and return it as the folded
 * scalar the YAML loader would hand to the evaluator.
 */
function gateSource(anchor) {
  const lines = patch.split('\n')
  const start = lines.findIndex((line) => line.includes(`&${anchor} !!js`))
  if (start === -1) throw new Error(`no !!js block anchored &${anchor}`)
  const indent = (line) => line.length - line.trimStart().length
  const base = indent(lines[start])
  const collected = []
  for (const line of lines.slice(start + 1)) {
    if (line.trim().length === 0) { collected.push(''); continue }
    if (indent(line) <= base) break
    collected.push(line.trim())
  }
  // The loader hands the evaluator a scalar whose inner indentation makes the
  // line breaks significant (a folded block preserves the breaks around
  // more-indented lines), so the statements stay separate. Joining with `\n`
  // reproduces that; a gate written as one expression parses either way.
  return collected.join('\n').trim()
}

/** A `profileContext.installAnchor` pointing at a manifest with this version. */
function anchorFor(version) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-acp-gate-'))
  const file = join(join(dir, 'package.json'))
  writeFileSync(file, JSON.stringify(version === null ? {} : { name: '@deepseek-ai/dsh', version }))
  return { file, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

const evaluate = (source) => new Function('ctx', 'process', `return (${source})`)

/** Evaluate one anchored gate for one CLI version (or no anchor at all). */
function runGate(source, version) {
  const handle = anchorFor(version)
  try {
    const ctx = {
      get: (id) => (id === 'profileContext'
        ? { installAnchor: version === null ? undefined : handle.file }
        : undefined),
    }
    return evaluate(source)(ctx, process)
  } finally {
    handle.cleanup()
  }
}

/**
 * One entry per anchored gate: what it means, which way it fails open, and the
 * expected value on every line. `absent`/garbage expectations encode the
 * direction — a row naming a package the line does not have must fail **closed**
 * (disabled), and a row naming a subpath the line no longer exports must fail
 * **open** (enabled), because disabling it would silently drop a tool.
 */
const GATES = [
  {
    anchor: 'legacyLine',
    subject: 'the ≤0.1.6 roster row (the registry replaced it at 0.1.7)',
    failOpen: false,
    cases: [
      { version: null, expected: true, why: 'no installAnchor: the old shape, keep the old row' },
      { version: '0.1.6-alpha.2', expected: true, why: 'the old roster still ships here' },
      { version: '0.1.7-rc.2', expected: false, why: 'first line with the registry roster' },
      { version: '0.2.2-rc.5', expected: false, why: 'registry roster' },
      { version: '0.3.0-rc.5', expected: false, why: 'registry roster' },
      { version: '0.4.0-rc.2', expected: false, why: 'pinned line' },
      { version: '', expected: true, why: 'empty version string fails closed' },
      { version: 'not-a-version', expected: true, why: 'unparseable version fails closed' },
    ],
    aliases: 4,
  },
  {
    anchor: 'modernSubagentRoster',
    subject: 'the list-agents row (subpath removed at 0.2.2-alpha.2) and the deprecated tool-presentation row',
    failOpen: false,
    cases: [
      { version: null, expected: false, why: 'no installAnchor (≤0.1.6 shape)' },
      { version: '0.1.6-alpha.2', expected: false, why: 'oldest declared line' },
      { version: '0.2.1-rc.5', expected: false, why: 'subpath still exported' },
      { version: '0.2.2-alpha.2', expected: true, why: 'first release without the subpath' },
      { version: '0.2.2-rc.5', expected: true, why: '0.2.2 line' },
      { version: '0.3.0-rc.5', expected: true, why: '0.3 line: subpath gone, presentation tool replaced' },
      { version: '0.4.0-rc.2', expected: true, why: 'pinned line: both packages gone from the closure' },
      { version: '', expected: false, why: 'empty version string' },
      { version: 'not-a-version', expected: false, why: 'unparseable version' },
    ],
    aliases: 3,
  },
  {
    anchor: 'toolScheduleLine',
    subject: 'the tool-schedule row (package first published on 0.2.1)',
    failOpen: true,
    cases: [
      { version: null, expected: true, why: 'no installAnchor: keep the row off' },
      { version: '0.1.6-alpha.2', expected: true, why: 'package absent on this line' },
      { version: '0.2.0-rc.2', expected: true, why: 'package absent on this line' },
      { version: '0.2.1-rc.2', expected: false, why: 'first line that ships the package' },
      { version: '0.2.2-rc.5', expected: false, why: '0.2.2 line' },
      { version: '0.3.0-rc.5', expected: false, why: '0.3 line' },
      { version: '0.4.0-rc.2', expected: false, why: 'pinned line' },
      { version: '', expected: true, why: 'empty version string fails closed' },
      { version: 'not-a-version', expected: true, why: 'unparseable version fails closed' },
    ],
    aliases: 2,
  },
  {
    anchor: 'toolOfficeLine',
    subject: 'the tool-office row (present on 0.2.2 only; tool-document replaced it at 0.3)',
    failOpen: true,
    cases: [
      { version: null, expected: true, why: 'no installAnchor: keep the row off' },
      { version: '0.1.6-alpha.2', expected: true, why: 'package absent on this line' },
      { version: '0.2.1-rc.5', expected: true, why: 'package absent on this line' },
      { version: '0.2.2-alpha.2', expected: false, why: 'first 0.2.2 prerelease' },
      { version: '0.2.2-rc.5', expected: false, why: '0.2.2 line' },
      { version: '0.2.2', expected: false, why: '0.2.2 release' },
      { version: '0.3.0-rc.1', expected: true, why: '0.3 replaced it with tool-document' },
      { version: '0.4.0-rc.2', expected: true, why: 'pinned line: package gone' },
      { version: '', expected: true, why: 'empty version string fails closed' },
      { version: 'not-a-version', expected: true, why: 'unparseable version fails closed' },
    ],
    aliases: 1,
  },
  {
    anchor: 'preLine030',
    subject: 'rows introduced at 0.3 (tool-cordis, tool-document, tool-registry-ptc) and the chat preset',
    failOpen: true,
    cases: [
      { version: null, expected: true, why: 'no installAnchor: keep 0.3-only rows off' },
      { version: '0.2.2-rc.5', expected: true, why: '0.2.2 does not ship them' },
      { version: '0.2.2', expected: true, why: '0.2.2 release' },
      { version: '0.3.0-rc.1', expected: false, why: 'first 0.3 prerelease' },
      { version: '0.3.0-rc.5', expected: false, why: '0.3 line' },
      { version: '0.4.0-rc.2', expected: false, why: 'pinned line' },
      { version: '', expected: true, why: 'empty version string fails closed' },
      { version: 'not-a-version', expected: true, why: 'unparseable version fails closed' },
    ],
    aliases: 4,
  },
  {
    anchor: 'postLine030',
    subject: 'the tool-executor-ptc row (removed when tool-registry-ptc arrived at 0.3)',
    failOpen: false,
    cases: [
      { version: null, expected: false, why: 'no installAnchor: keep the old row on' },
      { version: '0.2.1-rc.5', expected: false, why: '0.2.1 still ships the package' },
      { version: '0.2.2-rc.5', expected: false, why: '0.2.2 still ships the package' },
      { version: '0.3.0-rc.1', expected: true, why: '0.3 dropped the package' },
      { version: '0.3.0-rc.5', expected: true, why: '0.3 line' },
      { version: '0.4.0-rc.2', expected: true, why: 'pinned line' },
      { version: '', expected: false, why: 'empty version string fails open' },
      { version: 'not-a-version', expected: false, why: 'unparseable version fails open' },
    ],
    aliases: 0,
  },
  {
    anchor: 'preLine040',
    subject: 'the progress-updates row (first published on 0.4)',
    failOpen: true,
    cases: [
      { version: null, expected: true, why: 'no installAnchor: keep the row off' },
      { version: '0.3.0-rc.5', expected: true, why: '0.3 does not ship it' },
      { version: '0.4.0-rc.1', expected: false, why: '0.4 prerelease ships it' },
      { version: '0.4.0-rc.2', expected: false, why: 'pinned line' },
      { version: '0.4.0', expected: false, why: '0.4 release' },
      { version: '', expected: true, why: 'empty version string fails closed' },
      { version: 'not-a-version', expected: true, why: 'unparseable version fails closed' },
    ],
    aliases: 2,
  },
  {
    anchor: 'postLine040',
    subject: 'the delegation group (workflow-ptc/tool-workflow removed at 0.4)',
    failOpen: false,
    cases: [
      { version: null, expected: false, why: 'no installAnchor: keep the group on' },
      { version: '0.2.2-rc.5', expected: false, why: '0.2.2 has the workflow packages' },
      { version: '0.3.0-rc.5', expected: false, why: '0.3 still ships them' },
      { version: '0.4.0-rc.1', expected: true, why: '0.4 removed both packages' },
      { version: '0.4.0-rc.2', expected: true, why: 'pinned line' },
      { version: '', expected: false, why: 'empty version string fails open' },
      { version: 'not-a-version', expected: false, why: 'unparseable version fails open' },
    ],
    aliases: 2,
  },
  {
    anchor: 'pluginMarketLine',
    subject: 'the cordis preset plugin-market row (package from 0.2.2, only with profileContext)',
    failOpen: true,
    cases: [
      { version: null, expected: true, why: 'no installAnchor: keep the row off' },
      { version: '0.2.1-rc.5', expected: true, why: 'package absent before 0.2.2' },
      { version: '0.2.2-rc.5', expected: false, why: 'package shipped and profileContext present' },
      { version: '0.3.0-rc.5', expected: false, why: '0.3 line' },
      { version: '0.4.0-rc.2', expected: false, why: 'pinned line' },
      { version: '', expected: true, why: 'empty version string fails closed' },
      { version: 'not-a-version', expected: true, why: 'unparseable version fails closed' },
    ],
    aliases: 0,
  },
]


for (const gate of GATES) {
  const source = gateSource(gate.anchor)
  console.log(`\n${gate.anchor}: ${gate.subject} (${source.length} chars)`)
  for (const testCase of gate.cases) {
    const actual = runGate(source, testCase.version)
    check(`${gate.anchor}(${testCase.version ?? 'absent'}) === ${testCase.expected}`,
      actual === testCase.expected, `${testCase.why} — got ${actual}`)
  }
  // The aliases must stay aliases: a copy-pasted literal would drift silently.
  const aliases = patch.split('\n').filter((line) => line.includes(`disabled: *${gate.anchor}`)).length
  check(`${gate.anchor} is reused by ${gate.aliases} other preset(s)`, aliases === gate.aliases, `${aliases} aliases`)
  check(`${gate.anchor} is anchored exactly once`, patch.split(`&${gate.anchor}`).length - 1 === 1)
}

// A gate whose anchor is gone is a gate nobody runs.
const anchored = patch.match(/&[A-Za-z0-9]+ !!js/g) ?? []
check('every anchored !!js gate in the patch is covered here', anchored.length === GATES.length,
  `${anchored.length} anchored gates vs ${GATES.length} covered`)

console.log(failed === 0 ? 'PRESET GATE OK' : `${failed} CHECK(S) FAILED`)
process.exit(failed === 0 ? 0 : 1)
