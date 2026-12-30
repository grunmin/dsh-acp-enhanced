# ACP session fork

Date: 2026-12-30
Bridge version: 0.15.0

## Goal

Expose ACP's unstable `session/fork` method on the dsh lines that carry the SessionData layer, without widening the peer range and while keeping the child Agent owned by the bridge (so close and delete can release it).

## ACP contract

- `session/fork` is an unstable v1 method; the agent advertises `sessionCapabilities.fork: {}` when it supports it.
- `ForkSessionRequest` carries `sessionId`, optional `cursorId`, `cwd`, optional `additionalDirectories` and `mcpServers`, and unstable `systemPrompt` / `configOptions` entries gated by other capabilities.
- `ForkSessionResponse` requires `sessionId` and may carry `modes` and `configOptions`.
- A supplied `cursorId` must name a cursor the agent previously announced on the source session; any other id is rejected with `-32602`. Omitted or null forks the whole session.
- This bridge does not announce ACP session cursors, so every non-null `cursorId` is rejected as invalid params and the whole stored session is forked.

## DSH runtime findings

- dsh 0.3.0-rc.5 and 0.4.0-rc.2 both mount `ctx.sessionData` (via `session-data-persisted`) and `ctx.sessionQuery`, expose `SessionQueryEngine.observeSession(sessionId, options?)`, `ReadonlySessionData.fork(childId, { at, meta })`, and `agents.createFromData`.
- dsh 0.2.2 and older: no `sessionData` package/service; the older `SessionObservation` has no `data` member and its data has no `fork`. The bridge therefore does not advertise `session/fork` there and answers direct calls with method-not-found (`-32601`).
- 0.4 adds `sessionController.forkSession(sessionId, plan)`, which composes and publishes the child internally. ACP's profile does not mount `sessionController` (only the Web bundle does), and the convenience method discards the `AgentHandle`; using `sessionQuery` + `data.fork` + `agents.createFromData` directly gives the bridge the handle that close/delete need to dispose the child and release the persistence write lock.
- `createFromData` option difference: 0.3 requires `{ mode: 'create' }`; 0.4 accepts options with `mode: 'create'` and rejects only `mode: 'restore'`. Passing `mode: 'create'` works on both lines.
- Cold observations expose `persistedEventCount`; `readEvents(0, persistedEventCount ?? cursor + 1)` excludes the in-memory interrupted-turn closers that a cold read appends, so the fork boundary is always a stored event. Live observations use `cursor + 1`.
- `data.fork` requires an inclusive event seq that exists in the stored/observed log; it inherits the source cwd unless `meta.cwd` is given, copies only the requested header meta, and closes an open tail with synthetic fork closers.

## Implementation

- `lib/index.js`
  - `forkSupported()` requires `ctx.get('sessionData') !== undefined`, `sessionQuery.observeSession`, and `agents.createFromData`. `initialize` advertises `sessionCapabilities.fork` only when it is true.
  - `handlers.forkSession(params)`:
    1. checks open state and fork availability (method-not-found otherwise);
    2. validates `cwd` / `additionalDirectories` through `normalizeSessionParams`, rejects non-null `cursorId`, syncs MCP servers;
    3. observes the source via `sessionQuery.observeSession(sessionId)`, mapping `SESSION_QUERY_SESSION_NOT_FOUND` to ACP `-32002`;
    4. reads stored events up to `persistedEventCount ?? cursor + 1`, rejects a source with no stored event, resolves the whole-session cut at the last event's seq, and reads the source preset with `runningPresetFrom(events, observation.header)`;
    5. composes that preset with `blank: false` (a substituted composition would strand inherited tool calls), mapping preset client errors to invalid params;
    6. calls `data.fork(childId, { at: boundary, meta: { cwd, agentPreset } })` with a fresh UUID child id, releasing the observation lease in `finally`;
    7. creates the live child with `agents.createFromData(childData, { mode: 'create', agentOptions, setup })`, disposes it if the connection closed meanwhile, builds the bridge record with `makeRecord(handle)`, stores it in `sessions`, and returns `sessionId`, `modes` and `configOptions`, arming commands after the response.
  - Registered through `methods.agent.session.fork`.
- `scripts/compat/public-surface.json` — added `agents.createFromData`, the `sessionData` service, and `sessionQuery.observeSession` with upstream citations.

## Verification

| Check | Result |
|---|---|
| `node scripts/acp-smoke-keyless.mjs` on 0.4.0-rc.2 | pass; fork advertised, cold and live forks inherit the source permission mode, fork child prompts and lists, live fork children delete cleanly |
| `node scripts/acp-smoke-keyless.mjs` on 0.3.0-rc.5 | pass; fork advertised, cold and live forks work, delete undeclared and answers `-32601` |
| `node scripts/acp-smoke-keyless.mjs` on 0.2.1-rc.2 | pass; fork undeclared and answers `-32601` |
| Offline guards (api-surface, preset-gate, service-order, boot-classify, quiet, status, pack-check, launcher, docs-claim, support-claim, cancel-cause, codec/replay/session tests) | pass — all 19 guards green; api-surface reports 18 services, docs-claim reports 14 changelog versions with newest 0.15.0 |
| `pnpm install --frozen-lockfile` | pass (no dependency change; version bump does not touch the lockfile) |

## Out of scope and limitations

- `session/fork` remains an unstable ACP capability; it is advertised only on hosts with the 0.3+ `sessionData` layer.
- ACP session cursors are not announced or implemented; partial-history forks and `cursorId` values are rejected as invalid params.
- Forking a source that has no stored event fails as invalid params; the bridge does not synthesize an empty child.
- The model-backed e2e legs need `DEEPSEEK_API_KEY` and were not run locally.
