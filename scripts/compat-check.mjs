#!/usr/bin/env node
/**
 * Cross-generation link-time compatibility check for the acp bridge.
 *
 * The bridge statically imports pure helpers from the harness packages; a
 * removed named export is a hard ESM link-time failure that no runtime
 * fallback can absorb (that is exactly how 0.1.2-alpha.1 broke
 * `resolveSessionPreset`/`UnknownPresetError`/`PresetMountError` consumers).
 * This script installs each supported harness generation into a scratch
 * directory and imports the bridge from it, so this repo's own node_modules
 * (pinned to the newest generation) can never mask a link-time break against
 * an older one.
 *
 * The supported lines share the `agent/assistant-stream` frames API and the
 * declared service surface; the one runtime difference is the agent-preset
 * roster, whose packaging changed in 0.1.7 (`dsh-agent-presets` → a registry
 * plus one declaration row per preset). That difference is confined to
 * `cordis.patch.yml` (a generation-gated row) and one duck-typed member probe,
 * `presets.resolveMountable` → `presets.resolve`; both are exercised by the
 * boot matrix in `.github/workflows/ci.yml`, not here. Behaviour on a live host
 * is covered by the e2e runs in scripts/.
 *
 * Usage: node scripts/compat-check.mjs [--registry <npm-registry>]
 *   --registry defaults to the public npm registry: prerelease harness
 *   versions are typically absent from internal mirrors.
 */
import { spawnSync } from 'node:child_process'
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const repoDir = join(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const registryFlag = argv.indexOf('--registry')
const registry = registryFlag !== -1 ? argv[registryFlag + 1] : 'https://registry.npmjs.org'

// Runtime dependencies of the bridge itself (package.json "dependencies").
const bridgeDeps = {
  '@agentclientprotocol/sdk': '2.9.1',
  '@deepseek-ai/schemastery': '^3.18.1',
  zod: '^4.4.3',
}

// The supported API generations, all on the `agent/assistant-stream` frames
// line (0.1.3-alpha.2+) and all consuming the same declared service surface:
// "framesNext" is the 0.1.6 alpha line — the oldest line the peer range claims
// since 0.10.0 dropped 0.1.5-rc.2 — "framesRegistry" the 0.1.7 line that
// replaced the preset roster, "framesRegistry020" the 0.2.0 line, which
// kept that roster and moved only the host's peer gate, and
// "framesRegistry021" the 0.2.1 line, which changed nothing this repo consumes
// and is carried for the reason the guard exists: a declared line needs a
// link-time probe, not an assumption. Each mirrors the repo
// devDependency ranges (the same ranges the pinned @deepseek-ai/dsh CLI
// declares), so a fresh resolution matches what a real profile boot heals.
// `roster` names the agent-preset package that line ships, which the row the
// bridge's bundle patch inserts must also match.
const GENERATIONS = {
  framesNext: {
    label: '0.1.3-alpha.2+ (assistant-stream frames API, alpha line)',
    roster: '@deepseek-ai/dsh-agent-presets',
    // The 0.1.6 manifest declares these three as carets. Resolving them today
    // picks cordis 4.3 / plugin-include 1.3, whose export list no longer matches
    // what 0.1.6 imports (the 2026-11-04 cordis release changed preset-include
    // loading). Pin the floors the 0.1.6 line shipped against so this probe
    // tests the bridge against that line's own closure.
    deps: {
      '@deepseek-ai/cordis': '4.0.2',
      '@deepseek-ai/cordis-plugin-include': '1.0.7',
      '@deepseek-ai/cordis-plugin-loader': '1.0.3',
      '@deepseek-ai/dsh': '0.1.6-alpha.2',
      '@deepseek-ai/dsh-agent': '^0.1.6-alpha.2',
      '@deepseek-ai/dsh-agent-instructions': '^0.1.6-alpha.2',
      '@deepseek-ai/dsh-agent-presets': '^0.1.6-alpha.2',
      '@deepseek-ai/dsh-invariants': '^0.1.6-alpha.2',
      '@deepseek-ai/dsh-llm': '^0.1.6-alpha.2',
      '@deepseek-ai/dsh-mcp-client': '^0.1.6-alpha.2',
      '@deepseek-ai/dsh-permission-presets': '^0.1.6-alpha.2',
      '@deepseek-ai/dsh-session': '^0.1.6-alpha.2',
      '@deepseek-ai/dsh-session-query': '^0.1.6-alpha.2',
      '@deepseek-ai/dsh-skill': '^0.1.6-alpha.2',
      '@deepseek-ai/dsh-tools': '^0.1.6-alpha.2',
      '@deepseek-ai/dsh-user-approval': '^0.1.6-alpha.2',
    },
  },
  // 0.1.7 retires `@deepseek-ai/dsh-agent-presets` (last release 0.1.6-alpha.2)
  // in favour of `@deepseek-ai/dsh-agent-preset-registry` plus one
  // `@deepseek-ai/dsh-agent-preset` declaration per preset. Both are installed
  // here because the bridge's bundle patch names them; the exact pins mirror
  // what @deepseek-ai/dsh@0.1.7-rc.2 itself declares.
  framesRegistry: {
    label: '0.1.7+ (agent-preset registry API, rc line)',
    roster: '@deepseek-ai/dsh-agent-preset-registry',
    deps: {
      '@deepseek-ai/cordis': '~4.0.4',
      '@deepseek-ai/cordis-plugin-include': '~1.0.9',
      '@deepseek-ai/cordis-plugin-loader': '~1.0.5',
      '@deepseek-ai/dsh': '0.1.7-rc.2',
      '@deepseek-ai/dsh-agent': '0.1.7-rc.2',
      '@deepseek-ai/dsh-agent-instructions': '0.1.7-rc.2',
      '@deepseek-ai/dsh-agent-preset': '0.1.7-rc.2',
      '@deepseek-ai/dsh-agent-preset-registry': '0.1.7-rc.2',
      '@deepseek-ai/dsh-invariants': '0.1.7-rc.2',
      '@deepseek-ai/dsh-llm': '0.1.7-rc.2',
      '@deepseek-ai/dsh-mcp-client': '0.1.7-rc.2',
      '@deepseek-ai/dsh-permission-presets': '0.1.7-rc.2',
      '@deepseek-ai/dsh-session': '0.1.7-rc.2',
      '@deepseek-ai/dsh-session-query': '0.1.7-rc.2',
      '@deepseek-ai/dsh-skill': '0.1.7-rc.2',
      '@deepseek-ai/dsh-tools': '0.1.7-rc.2',
      '@deepseek-ai/dsh-user-approval': '0.1.7-rc.2',
    },
  },
  // 0.2.0 keeps the registry roster and every imported symbol; what moved is the
  // host's own peer gate (`evaluatePluginCompatibility`, dsh-app-boot /
  // dsh-plugin-manager), which compares the running version against a bundle's
  // declared ranges with real semver. A range that stops at `^0.1.7-alpha.1`
  // does not contain `0.2.0-rc.2` — caret ceilings expand to `<0.2.0-0` — so the
  // profile silently drops the bridge's whole patch layer. `@deepseek-ai/dsh`
  // pins the CLI; the rest reproduce the closure it resolves (a few arrive
  // transitively and are named here only because the link probe imports them).
  framesRegistry020: {
    label: '0.2.0+ (agent-preset registry API, 0.2 line)',
    roster: '@deepseek-ai/dsh-agent-preset-registry',
    deps: {
      '@deepseek-ai/cordis': '~4.0.4',
      '@deepseek-ai/cordis-plugin-include': '~1.0.9',
      '@deepseek-ai/cordis-plugin-loader': '~1.0.5',
      '@deepseek-ai/dsh': '0.2.0-rc.2',
      '@deepseek-ai/dsh-agent': '0.2.0-rc.2',
      '@deepseek-ai/dsh-agent-instructions': '0.2.0-rc.2',
      '@deepseek-ai/dsh-agent-preset': '0.2.0-rc.2',
      '@deepseek-ai/dsh-agent-preset-registry': '0.2.0-rc.2',
      '@deepseek-ai/dsh-invariants': '0.2.0-rc.2',
      '@deepseek-ai/dsh-llm': '0.2.0-rc.2',
      '@deepseek-ai/dsh-mcp-client': '0.2.0-rc.2',
      '@deepseek-ai/dsh-permission-presets': '0.2.0-rc.2',
      '@deepseek-ai/dsh-session': '0.2.0-rc.2',
      '@deepseek-ai/dsh-session-query': '0.2.0-rc.2',
      '@deepseek-ai/dsh-skill': '0.2.0-rc.2',
      '@deepseek-ai/dsh-tools': '0.2.0-rc.2',
      '@deepseek-ai/dsh-user-approval': '0.2.0-rc.2',
    },
  },
  // 0.2.1 imports the same surface and adopts the same roster, so this
  // generation exists for the claim, not for a behaviour: the pins reproduce
  // what @deepseek-ai/dsh@0.2.1-rc.2 resolves, with one structural difference —
  // `@deepseek-ai/dsh-invariants` is *absent*, because upstream stopped
  // publishing it at 0.2.0-rc.2 and 0.2.1 no longer depends on it. A generation
  // that kept installing it would prove a closure the line does not have; the
  // peer and devDependency were dropped for the same reason (package.json).
  framesRegistry021: {
    label: '0.2.1+ (agent-preset registry API, 0.2.1 line)',
    roster: '@deepseek-ai/dsh-agent-preset-registry',
    deps: {
      '@deepseek-ai/cordis': '~4.0.5',
      '@deepseek-ai/cordis-plugin-include': '~1.0.10',
      '@deepseek-ai/cordis-plugin-loader': '~1.0.6',
      '@deepseek-ai/dsh': '0.2.1-rc.2',
      '@deepseek-ai/dsh-agent': '0.2.1-rc.2',
      '@deepseek-ai/dsh-agent-instructions': '0.2.1-rc.2',
      '@deepseek-ai/dsh-agent-preset': '0.2.1-rc.2',
      '@deepseek-ai/dsh-agent-preset-registry': '0.2.1-rc.2',
      '@deepseek-ai/dsh-llm': '0.2.1-rc.2',
      '@deepseek-ai/dsh-mcp-client': '0.2.1-rc.2',
      '@deepseek-ai/dsh-permission-presets': '0.2.1-rc.2',
      '@deepseek-ai/dsh-session': '0.2.1-rc.2',
      '@deepseek-ai/dsh-session-query': '0.2.1-rc.2',
      '@deepseek-ai/dsh-skill': '0.2.1-rc.2',
      '@deepseek-ai/dsh-tools': '0.2.1-rc.2',
      '@deepseek-ai/dsh-user-approval': '0.2.1-rc.2',
    },
  },
  // 0.2.2 imports the same surface again; the line's breaking change is inside a
  // package the bridge's *patch rows* name rather than one it imports:
  // `@deepseek-ai/dsh-tool-subagent-control` dropped its `./list-agents` subpath
  // export at 0.2.2-alpha.2 and registers `list_agents` from the main entry
  // instead (0.2.1's main entry registers nothing). The bridge's three
  // `tool-subagent-list-agents` rows are version-gated in `cordis.patch.yml`, so
  // this generation pins the package without exercising that subpath. The cordis
  // pins follow what @deepseek-ai/dsh@0.2.2-rc.5 declares (~4.1.0 / ~1.1.0 /
  // ~1.1.0), and `@deepseek-ai/dsh-invariants` is still absent.
  framesRegistry022: {
    label: '0.2.2+ (agent-preset registry API, 0.2.2 line)',
    roster: '@deepseek-ai/dsh-agent-preset-registry',
    deps: {
      '@deepseek-ai/cordis': '~4.1.0',
      '@deepseek-ai/cordis-plugin-include': '~1.1.0',
      '@deepseek-ai/cordis-plugin-loader': '~1.1.0',
      '@deepseek-ai/dsh': '0.2.2-rc.5',
      '@deepseek-ai/dsh-agent': '0.2.2-rc.5',
      '@deepseek-ai/dsh-agent-instructions': '0.2.2-rc.5',
      '@deepseek-ai/dsh-agent-preset': '0.2.2-rc.5',
      '@deepseek-ai/dsh-agent-preset-registry': '0.2.2-rc.5',
      '@deepseek-ai/dsh-llm': '0.2.2-rc.5',
      '@deepseek-ai/dsh-mcp-client': '0.2.2-rc.5',
      '@deepseek-ai/dsh-permission-presets': '0.2.2-rc.5',
      '@deepseek-ai/dsh-session': '0.2.2-rc.5',
      '@deepseek-ai/dsh-session-query': '0.2.2-rc.5',
      '@deepseek-ai/dsh-skill': '0.2.2-rc.5',
      '@deepseek-ai/dsh-tools': '0.2.2-rc.5',
      '@deepseek-ai/dsh-user-approval': '0.2.2-rc.5',
    },
  },
  // 0.3.0 keeps the same imported surface and roster. What changes for the
  // bridge is the *preset* content the patch rows copy: chat arrives, tool-cordis
  // and tool-document join standard/ptc, tool-executor-ptc becomes
  // tool-registry-ptc, and cordis excludes two built-in skills. Every row that
  // names a package a line does not ship is version-gated in cordis.patch.yml.
  framesRegistry030: {
    label: '0.3.0+ (agent-preset registry API, 0.3 line)',
    roster: '@deepseek-ai/dsh-agent-preset-registry',
    deps: {
      '@deepseek-ai/cordis': '~4.2.1',
      '@deepseek-ai/cordis-plugin-include': '~1.2.1',
      '@deepseek-ai/cordis-plugin-loader': '~1.2.1',
      '@deepseek-ai/dsh': '0.3.0-rc.5',
      '@deepseek-ai/dsh-agent': '0.3.0-rc.5',
      '@deepseek-ai/dsh-agent-instructions': '0.3.0-rc.5',
      '@deepseek-ai/dsh-agent-preset': '0.3.0-rc.5',
      '@deepseek-ai/dsh-agent-preset-registry': '0.3.0-rc.5',
      '@deepseek-ai/dsh-llm': '0.3.0-rc.5',
      '@deepseek-ai/dsh-mcp-client': '0.3.0-rc.5',
      '@deepseek-ai/dsh-permission-presets': '0.3.0-rc.5',
      '@deepseek-ai/dsh-session': '0.3.0-rc.5',
      '@deepseek-ai/dsh-session-query': '0.3.0-rc.5',
      '@deepseek-ai/dsh-skill': '0.3.0-rc.5',
      '@deepseek-ai/dsh-tools': '0.3.0-rc.5',
      '@deepseek-ai/dsh-user-approval': '0.3.0-rc.5',
    },
  },
  // 0.4.0 changes the copied presets again: progress-updates joins standard,
  // ptc and cordis; the delegation group (workflow-ptc/tool-workflow) leaves
  // them; tool-subagent drops backgroundMode in favour of modelSelection +
  // modelDiscovery; plugin-market appears in the copied rows. The link probe
  // still imports the same bridge entry.
  framesRegistry040: {
    label: '0.4.0+ (agent-preset registry API, 0.4 line)',
    roster: '@deepseek-ai/dsh-agent-preset-registry',
    deps: {
      '@deepseek-ai/cordis': '~4.3.0',
      '@deepseek-ai/cordis-plugin-include': '~1.3.0',
      '@deepseek-ai/cordis-plugin-loader': '~1.3.0',
      '@deepseek-ai/dsh': '0.4.0-rc.2',
      '@deepseek-ai/dsh-agent': '0.4.0-rc.2',
      '@deepseek-ai/dsh-agent-instructions': '0.4.0-rc.2',
      '@deepseek-ai/dsh-agent-preset': '0.4.0-rc.2',
      '@deepseek-ai/dsh-agent-preset-registry': '0.4.0-rc.2',
      '@deepseek-ai/dsh-llm': '0.4.0-rc.2',
      '@deepseek-ai/dsh-mcp-client': '0.4.0-rc.2',
      '@deepseek-ai/dsh-permission-presets': '0.4.0-rc.2',
      '@deepseek-ai/dsh-session': '0.4.0-rc.2',
      '@deepseek-ai/dsh-session-query': '0.4.0-rc.2',
      '@deepseek-ai/dsh-skill': '0.4.0-rc.2',
      '@deepseek-ai/dsh-tools': '0.4.0-rc.2',
      '@deepseek-ai/dsh-user-approval': '0.4.0-rc.2',
    },
  },
}

let failed = 0
for (const [name, generation] of Object.entries(GENERATIONS)) {
  const scratch = mkdtempSync(join(tmpdir(), `dsh-acp-compat-${name}-`))
  try {
    writeFileSync(join(scratch, 'package.json'), JSON.stringify({
      name: 'dsh-acp-compat-probe',
      private: true,
      type: 'module',
      dependencies: { ...generation.deps, ...bridgeDeps },
    }, null, 2))
    // Scratch installs run under pnpm (the repo's own manager): its lenient
    // auto-install-peers resolves the prerelease peer chains the same way a
    // real profile boot does, where npm's strict resolver walks them into
    // unresolvable conflicts against exact pins.
    const installed = spawnSync('pnpm', ['install', '--silent', `--registry=${registry}`], { cwd: scratch, encoding: 'utf8' })
    if (installed.status !== 0) {
      console.log(`FAIL  [${name}] npm install of the generation failed: ${(installed.stderr || '').split('\n').slice(-3).join(' ')}`)
      failed += 1
      continue
    }
    // Import the bridge with the scratch tree as its resolution root.
    cpSync(join(repoDir, 'lib'), join(scratch, 'lib'), { recursive: true })
    cpSync(join(repoDir, 'package.json'), join(scratch, 'package.json'))
    const host = await import(pathToFileURL(join(scratch, 'lib', 'index.js')).href)
    const llmVersion = (await import(pathToFileURL(join(scratch, 'node_modules', '@deepseek-ai', 'dsh-llm', 'package.json')).href, { with: { type: 'json' } })).default.version
    const presetsKeys = Object.keys(await import(pathToFileURL(join(scratch, 'node_modules', ...generation.roster.split('/'), 'lib', 'index.js')).href))
    console.log(`PASS  [${name}] bridge imports clean under ${generation.label} (dsh-llm ${llmVersion}; ${generation.roster} exports ${presetsKeys.length} symbols; bridge exports ${Object.keys(host).length})`)
  } catch (error) {
    console.log(`FAIL  [${name}] bridge failed to import under ${generation.label}: ${error.message}`)
    failed += 1
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}
console.log(failed === 0 ? `\nCOMPAT CHECK PASSED (${Object.keys(GENERATIONS).length} generations link clean)` : `\nCOMPAT CHECK FAILED (${failed} generation(s))`)
process.exit(failed === 0 ? 0 : 1)
