# Host-line binding for `installModelSelection`

Status: implemented after 0.12.1 shipped (npm `0.12.1` carries the crash; 0.12.2 carries the fix).

## 1. Symptom

The 0.1.6-alpha.2 CI legs went red on the full e2e, both node lines, at the *second* step of the
first prompt — after a tool call had already run:

```
FATAL: session/prompt: {"code":-32603,"message":"Internal error: turn failed: Cannot read properties of undefined (reading 'provider')"}
```

The keyless smoke stayed green (it never runs a tool round-trip), and the 0.1.7–0.2.2 legs stayed
green, so the failure was specific to the oldest supported line and to a turn that calls a tool.

## 2. Root cause

`lib/index.js` imported `installModelSelection` from `@deepseek-ai/dsh-agent`, which resolves to
**this package's own node_modules** copy (`0.2.2-rc.5`) even when the booting CLI is 0.1.6. That
helper is not a pure value helper: it installs loop listeners, and its behaviour is defined by the
host loop that dispatches them.

- 0.1.x–0.2.1 implementation (`installModelSelection(ctx, selection)`) couples the selection to the
  request through `system-prompt/assemble` + `agent/request`.
- 0.2.2 implementation (`installModelSelection(ctx)`) registers an `agent/pre-step` listener that
  reads `modelSelection` from the payload: `modelSelection.provider === previous.provider`.

The 0.1.6 loop does not send `modelSelection` in `agent/pre-step`, so the 0.2.2 listener read
`undefined.provider` on the second step. The 0.1.7+ loops do send it, which is why only the 0.1.6
cell failed.

Evidence: a temporary `console` in the 0.1.6 loop's `turn/end` catch printed the stack, and it
pointed at `…/dsh-acp-enhanced/node_modules/.pnpm/@deepseek-ai+dsh-agent@0.2.2-rc.5/...:237` — the
bridge's copy, not the CLI's own tree.

## 3. Offline reproduction

No API key needed: a local OpenAI-compatible mock (`/tmp/mock-llm.mjs`, not shipped) answers the
first request with a `bash` tool call and the second with text. A scratch home
(`DSH_HOME=/tmp/dsh016-home`) installs dsh 0.1.6-alpha.2 with `--before=2026-11-01`, and the profile
patch declares a `mock` provider through `@deepseek-ai/dsh-llm-pi-ai`:

```
node tmp/roundtrip-probe.mjs
before: {"ok":false,"error":"Internal error: turn failed: Cannot read properties of undefined (reading 'provider')"}
after:  {"ok":true,"stopReason":"end_turn"}
```

Model switching on the same host, observed on the mock's wire log (`model=` field):

```
before fix: unreachable (the turn dies first)
after fix:  call 11 model=mock-2   ← set_config_option('model', 'mock/mock-2') reached the request
```

## 4. Fix

`selectionInstaller()` resolves `@deepseek-ai/dsh-agent` from the **host tree** —
`createRequire(ctx.get('profileContext').installAnchor)('@deepseek-ai/dsh-agent')` — and falls back
to the bundled copy only when the anchor is missing or the install cannot be resolved (a bare
`node` harness, or a dev checkout that links the same generation it runs). One resolution per
process, warned once when it fails.

`profileContext` was added to `scripts/compat/public-surface.json` with its upstream citations
(`docs/capability-seams.md: ctx.profileContext`, owner `packages/boot/app-boot`, plus
`lib/types/profile-context.d.ts`'s `readonly installAnchor: string`). The bridge's own preset gates
already read `profileContext.installAnchor`; this is the first use from `lib/`.

## 5. Verification

| Check | Result |
| --- | --- |
| 0.1.6 mock round-trip | fails before, `end_turn` after |
| 0.1.6 model switch | `mock-2` observed in the request body |
| 0.2.1 host (this machine) | round-trip and switch both `end_turn`, `mock-2` on the wire |
| keyless smoke, 0.2.1 | passes |
| offline suite (20 scripts) | passes |
| CI, 0.1.6 legs | the step that failed now passes (see the 0.12.2 run) |

## 6. Lesson

"Every harness import is a pure helper, so a copy from this package's node_modules is equivalent"
was true until a helper started installing listeners. A future import that touches dispatch,
not config values, needs the same host-tree binding; the surface guard is not what catches this —
a model-backed second step is.
