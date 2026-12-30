# ACP session resume and conditional delete

Date: 2026-12-30
Bridge version: 0.14.0

## Goals

Expose the two stable ACP session-lifecycle methods the bridge was still missing, on the already-supported dsh lines, without widening the peer range or the link-time surface:

1. `session/resume` — reattach a stored session without replaying its history.
2. `session/delete` — delete a live or stored session when the mounted persistence backend supports deletion.

## ACP contract

- `session/resume` is a stable v1 method. `ResumeSessionRequest` carries `sessionId`, `cwd`, optional `additionalDirectories` and `mcpServers`; `ResumeSessionResponse` carries optional `modes` and `configOptions`. The agent advertises `sessionCapabilities.resume: {}`.
- `session/delete` is a stable v1 method. `DeleteSessionRequest` carries `sessionId`; the response is an empty object. The agent advertises `sessionCapabilities.delete: {}` only when it supports deletion.
- An agent that does not support a method must not advertise its capability; a direct call answers JSON-RPC method-not-found (`-32601`).

## DSH runtime findings

- `session/resume` needs no new harness surface. `agents.resume({ resumeSessionId, agentOptions, setup })` is the same path `session/load` already uses; the difference is whether the bridge calls `replayHistory` after attaching.
- `session/delete` maps to the 0.4 persistence contract: `sessionPersistence.capabilities().delete` reports availability, and `reserveDeletion(id)` returns a reservation with `delete()` / `release()`.
- Runtime probes on the installed trees:
  - `0.4.0-rc.2` JSONL: `capabilities().delete` is `true`; `reserveDeletion` works for live-then-disposed sessions and for an absent id (delete is idempotent).
  - `0.4.0-rc.2` SQLite: docs specify `delete: false` and `reserveDeletion` rejecting with `SESSION_DELETE_UNSUPPORTED`; the bridge follows the advertised capability.
  - `0.3.0-rc.5`: the installed `dsh-session-persistence` and JSONL packages have no `capabilities()` or `reserveDeletion` members, and the 0.3 docs have no session-deletion section. The bridge therefore advertises neither capability and answers `session/delete` with `-32601`.
  - `0.2.1-rc.2` and older: same absence, same fallback.
- Error mapping: `SessionAlreadyOwnedError` (name) becomes invalid params naming the active session; `SESSION_DELETE_UNSUPPORTED` (HarnessError code) becomes method-not-found; the reservation's `release()` runs in `finally` as a best-effort guard even though `delete()` releases it on success.

## Implementation

- `lib/index.js`
  - `persistenceCanDelete(persistence)` duck-types `capabilities().delete === true`, because older persistence services have no `capabilities()`; a throwing probe reads as false.
  - `initialize` advertises `resume: {}` unconditionally and adds `delete: {}` only when `persistenceCanDelete(ctx.get('sessionPersistence'))` is true.
  - `attachSession(params, { replay, during })` now owns validation, MCP sync, the live-record branch, persisted-fact lookup, preset composition, `agents.resume`, the closed-during-attach check, record construction, config-option assembly and command broadcast. `session/load` calls it with `replay: true`; `session/resume` calls it with `replay: false`.
  - `deleteSession` checks the same capability first, cancels (`{ kind: 'disposed' }`) and settles a live prompt, disposes the live record, reserves deletion, deletes, and releases in `finally`.
  - Both methods are registered through `methods.agent.session.resume` and `methods.agent.session.delete`.
- `scripts/acp-smoke-keyless.mjs` — added capability, resume, no-replay, delete-true and delete-false assertions across the ACP wire.
- `scripts/acp-resume-test.mjs` — updated capability expectations and made the end-of-session delete check conditional on the advertised capability.
- `scripts/acp-doctor.mjs` — comment refreshed: direct artifact removal stays independent of the backend delete capability.

## Verification

| Check | Result |
|---|---|
| `node scripts/acp-smoke-keyless.mjs` on 0.4.0-rc.2 (JSONL) | pass; delete advertised and exercised (live delete, list omission, failed resume, idempotent repeat) |
| `node scripts/acp-smoke-keyless.mjs` on 0.3.0-rc.5 | pass; resume works, delete undeclared and answers `-32601` |
| `node scripts/acp-smoke-keyless.mjs` on 0.2.1-rc.2 | pass; resume works, delete undeclared and answers `-32601` |
| Offline guards (api-surface, preset-gate, service-order, boot-classify, quiet, status, pack-check, launcher, docs-claim, support-claim, cancel-cause, codec/replay/session tests) | pass — all 19 guards green after the docs and allow-list updates |
| `pnpm install --frozen-lockfile` | pass (no dependency change; version bump does not touch the lockfile) |

## Out of scope and limitations

- `session/fork` was out of scope for 0.14.0; it is implemented in 0.15.0 (see `2026-12-30-session-fork.md`).
- `session/resume` deliberately does not replay stored messages; clients that need the transcript call `session/load`.
- Deletion availability is a backend property: on dsh 0.4 SQLite and on 0.3-and-older lines the capability is absent and persisted logs stay on disk.
- The model-backed e2e legs (including the updated `acp-resume-test.mjs`) need `DEEPSEEK_API_KEY` and were not run locally.
