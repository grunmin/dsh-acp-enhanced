#!/usr/bin/env node
/**
 * Pin how the bridge resolves the optional `userQuestions` service.
 *
 * dsh 0.2.2 applies `@deepseek-ai/dsh-user-questions` *after* this plugin: at
 * `apply` time `ctx.get('userQuestions')` is `undefined`, and the service shows
 * up a moment later. A boot-time capture therefore does not fail a boot — it
 * silently unregisters the elicitation-backed `ask_user_question` tool and its
 * answerer, and the model then falls through to the harness's own
 * `dsh-tool-ask-user` row, which has no UI answerer under ACP and fails every
 * question with `NO_PROVIDER`. Measured on 0.2.2-rc.5; 0.2.1 resolves the
 * service before the plugin, so only a per-line boot shows the difference.
 *
 * Every consumer runs after `initialize`, which is always later than `apply`,
 * so the accessor belongs in a function. This guard reads `lib/index.js` and
 * fails if the capture comes back.
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const source = readFileSync(join(root, 'lib', 'index.js'), 'utf8')

let failed = 0
function check(label, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failed += 1
}

check('the service is not captured at boot',
  !/const\s+userQuestions\s*=\s*ctx\.get\(/.test(source),
  'a boot-time `ctx.get` sees undefined on dsh 0.2.2')

check('the service is resolved through a function',
  /const\s+userQuestions\s*=\s*\(\)\s*=>\s*ctx\.get\('userQuestions'\)/.test(source))

check('registration resolves the service once it is needed',
  /const\s+questionService\s*=\s*userQuestions\(\)/.test(source),
  'syncClientTools runs on initialize, long after apply')

check('the question tool calls the resolved service, not a capture',
  !/await\s+userQuestions\.ask\(/.test(source) && /await\s+questionService\.ask\(/.test(source))

console.log(failed === 0 ? 'SERVICE ORDER OK' : `${failed} CHECK(S) FAILED`)
process.exit(failed === 0 ? 0 : 1)
