# Changelog

Release history for `dsh-acp-enhanced`, newest first. Versions match the git tags (`vX.Y.Z`)
and the npm releases. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

The [README](README.md) describes what the bridge *is* and which harness lines it supports
today; per-release notes live here instead. The long-form engineering records — what was
measured, what was rejected, what is left to verify — are in [`docs/plans/`](docs/plans/),
linked from each entry. A Chinese mirror is kept at [CHANGELOG-zh.md](CHANGELOG-zh.md).

## [0.15.0] - 2026-12-30

ACP's unstable `session/fork` method is now exposed where the harness has the 0.3+ SessionData layer. The bridge observes the source without resuming it, forks the stored prefix at the whole-session cut, composes the source preset, and owns the resulting child Agent handle so `session/close` and `session/delete` can release it. Long-form record:
[`docs/plans/2026-12-30-session-fork.md`](docs/plans/2026-12-30-session-fork.md).

### Added

- **\`waitForSubagents\`** — `session/prompt` now stays open until the root agent's whole subagent tree is idle, not only the root's own turn (`waitForSubagents: false` or `DSH_ACP_WAIT_SUBAGENTS=false` restores immediate return). Cancellation, a new prompt and errors end the wait early; when the host's `subagents.waitForTreeWork` is unavailable, the bridge falls back to waiting for the root's own quiescence. This adds the `waitForTreeWork` public-surface declaration and `scripts/acp-subagent-wait-test.mjs`.
- **`session/fork`** — advertised as `sessionCapabilities.fork` only when the host exposes `sessionData`, `sessionQuery.observeSession` and `agents.createFromData` (dsh 0.3 and 0.4; absent on 0.2.2 and older). The handler validates `cwd`, `additionalDirectories` and `mcpServers`, rejects every non-null `cursorId` as invalid params because this bridge announces no ACP session cursors, observes cold or live sources through `sessionQuery`, resolves the whole-session cut at the last stored event, calls `ReadonlySessionData.fork` with `cwd` and the inherited preset, creates the child through `agents.createFromData` (passing `mode: 'create'`, which 0.3 requires and 0.4 ignores), and returns `sessionId`, `modes` and `configOptions`. A missing source maps to `-32002`; a source with no stored events or an unresolvable preset maps to invalid params.
- **Public-surface allow-list** — declared `agents.createFromData`, the `sessionData` service and `sessionQuery.observeSession` with their upstream citations.

### Tests

- **`scripts/acp-smoke-keyless.mjs`** now checks the `fork` capability gate, rejects an unannounced cursor with `-32602`, forks both a closed (cold) source and a live source into bridge-owned children that inherit the source permission mode, prompts the forked child, lists it, and deletes live forked children where `session/delete` is advertised. On 0.2.1 it asserts `session/fork` answers method-not-found.
- The added resume permission-mode assertion also pins that a durable mode switch survives `session/resume` and is inherited by `session/fork`.

## [0.14.0] - 2026-12-30

ACP's stable session-lifecycle methods are now exposed where the mounted harness supports them. `session/resume` reattaches a stored session without replaying its history, and `session/delete` is advertised only when the persistence backend reports `capabilities().delete`. Long-form record:
[`docs/plans/2026-12-30-session-lifecycle.md`](docs/plans/2026-12-30-session-lifecycle.md).

### Added

- **`session/resume`** — advertised in `sessionCapabilities.resume` and implemented on the same attach path as `session/load`; it honours `cwd`, `additionalDirectories` and `mcpServers` and returns `configOptions` plus `modes`, while leaving history replay to `session/load`.
- **Conditional `session/delete`** — advertised as `sessionCapabilities.delete` only when the mounted persistence backend reports `capabilities().delete` (0.4 JSONL; the SQLite backend reports false, and 0.3 and older expose no delete API). It cancels and disposes a live record, then reserves and deletes the stored log, mapping an owned session to invalid params and an unsupported backend to method-not-found; a missing session deletes idempotently.

### Tests

- **`scripts/acp-smoke-keyless.mjs`** now pins the `resume` capability, resumes a closed session with additional roots without history replay, deletes the live resumed session where advertised (list omission, failed resume, idempotent repeat), and asserts method-not-found where the capability is absent.
- **`scripts/acp-resume-test.mjs`** checks the `resume` capability and exercises `session/delete` when advertised, keeping the unchanged-list assertion for older lines.

## [0.13.0] - 2026-12-30

The 0.3.0 and 0.4.0 lines are now declared, booted and matrixed. Neither line changes an API the
bridge imports: what moved is the preset content the patch copies from `@deepseek-ai/dsh-web-app`.
0.3 adds the `chat` preset and the `tool-cordis`, `tool-document` and `tool-registry-ptc` rows
(ending `tool-office` and `tool-executor-ptc`), and 0.4 adds `progress-updates` and drops the
`delegation`/workflow group. The copies follow that shape with a version gate on every row a line
cannot resolve, and the subagent rows carry both the 0.1.7–0.2.1 and 0.2.2+ configuration keys so
each line's own schema keeps the pair it knows. Long-form record:
[`docs/plans/2026-12-30-dsh-0.3-0.4-support.md`](docs/plans/2026-12-30-dsh-0.3-0.4-support.md).

### Added

- **dsh 0.3.0 and 0.4.0 support** — peer ranges widened with `^0.3.0-rc.5 || ^0.4.0-rc.2`, both
  lines added to the CI boot matrix (node 24 only, since their manifests require ≥24) and to
  `scripts/compat-check.mjs`'s link generations; `scripts/support-claim-test.mjs` now covers all
  seven declared lines and the new ceiling edges.
- **Preset fidelity to `dsh-web-app@0.4.0-rc.2`** — the `chat` preset (0.3+) joins the ACP
  dropdown; copied presets gain `progress-updates` (0.4+), `tool-cordis` and `tool-document`
  (0.3+), `tool-registry-ptc` (0.3+, replacing `tool-executor-ptc`), and the profile-aware
  `tool-plugin-market` row (0.2.2+). The `delegation` group is switched off from 0.4 on, where
  upstream removed `workflow-ptc`/`tool-workflow`; `tool-presentation` is kept only below 0.2.2.
- **Subagent configuration on every line** — the copied subagent rows send both the old
  `modelSelectionSettings`/`backgroundMode` pair and the 0.2.2+ `modelSelection`/`modelDiscovery`
  pair; the non-strict schemas keep the pair each line understands, so 0.2.2–0.4 regain model
  selection that the old copy had silently dropped.
- **New preset gate test coverage** — `scripts/preset-gate-test.mjs` evaluates nine anchored gates
  across the seven lines, including the 0.3/0.4 row boundaries and the fail-open/fail-closed
  directions.

### Changed

- Copied preset prose and configuration follow 0.4: the plan-mode section, the cordis persona
  sentence, `skill-filesystem.customSkillDirs` in standard/ptc and cordis's
  `excludedSkills` (ignored by older non-strict schemas).

### Tests

- **0.1.6 link probe no longer drifts on fresh resolution** — the `framesNext` generation now pins cordis 4.0.2 / plugin-include 1.0.7 / plugin-loader 1.0.3 (the floors the 0.1.6 manifest declares) so a clean install reproduces that line instead of resolving the 2026-11-04 cordis release whose export list no longer matches.
- Keyless smoke passes on 0.2.2-rc.5, 0.3.0-rc.5 and 0.4.0-rc.2; on the 0.3/0.4 probes it also
  composes the `chat`, `ptc`, `minimal` and `cordis` presets (forced via `DSH_ACP_PRESET`).
  Quiet switch and MCP mount pass on 0.4.0-rc.2. The offline guards, package integrity and launcher
  contract pass.

## [0.12.2] - 2026-11-25

The 0.1.6 line crashed on any turn that called a tool: the bridge installed its own copy of
`installModelSelection`, whose 0.2.2 listeners read a `modelSelection` field the 0.1.6 loop never
sends, so the second step of such a turn died with `Cannot read properties of undefined (reading
'provider')`. The helper is now resolved from the running CLI's own tree. Patch release under this
repo's policy: tag and npm only, no GitHub release.

### Fixed

- **0.1.6 turns that call a tool** — `installModelSelection` is not a pure value helper: it installs
  loop listeners whose payload shape the host defines. This package's copy (0.2.2-rc.5) registers an
  `agent/pre-step` listener reading `modelSelection`, which the 0.1.6 loop does not pass, so the
  listener threw on the second step and took the turn down. The bridge now resolves the helper from
  the host tree (`createRequire(profileContext.installAnchor)('@deepseek-ai/dsh-agent')`) and falls
  back to its bundled copy only when the anchor is missing or unresolvable, keeping every line on
  the implementation it ships. `profileContext` joins the public-surface allowlist with its upstream
  citations; the preset gates already read the same anchor.

### Tests

- New `docs/plans/2026-11-25-host-line-helper-binding.md` records the diagnosis and the offline
  reproduction: a local OpenAI-compatible mock returns a tool call on the first request and text on
  the second, so a scratch home running dsh 0.1.6-alpha.2 reproduces the crash without an API key.
  With the fix that round trip ends `end_turn`, and `set_config_option('model', …)` is observed on
  the mock's wire log — the 0.1.6 route coupling works again, which skipping the helper would have
  lost.
- Re-verified on the 0.2.1 host: round trip and model switch both `end_turn`, plus the keyless
  smoke and the offline suite.

## [0.12.1] - 2026-11-25

Two fixes since 0.12.0: the 0.2.2 model-selection regression that made `/model` and the footer
dropdown name a route the session was not running on, and quiet mode reverting to the profile
default whenever the editor reloaded a thread. `/status` is rebuilt on the telemetry readout the
same work introduced. The READMEs also picked up the ACP 2.x surface and the `/quiet` command in
their command list. Patch release under this repo's policy: tag and npm only, no GitHub release.

### Fixed

- **Model selection on the 0.2.2 line** — that line fixes each step's request route from the
  agent's own durable selection (`agent.model.current()`), and the two-argument
  `installModelSelection(ctx, selection)` this bridge was written against ignores its second
  argument there, so `/model` and the editor dropdown updated bridge-side bookkeeping only. The
  dispatch kept the create-time fallback or the last recorded request, and `/status` plus the
  dropdown named a route the session did not run on. The selection now reaches the dispatch
  through `agent.model.select()` on every switch, and once at record creation when nothing routes
  the agent yet (guarded, so a resumed session's recorded choice is never clobbered); read-back
  prefers `agent.model.current()`, so display and dispatch share one source of truth. An effort
  the adapter defaulted on a logged request is omitted on read-back instead of being pinned.
- **`/status` readout** — k/M token units with a usage bar and percentage, cumulative session
  token consumption folded from committed `assistant/message` usage, the latest sample's
  in/out/reasoning/cache breakdown, generation speed (tok/s), cache hit rate and tool timing.
  Facts a session has not produced read as `—`, and a route with no declared window reports
  `window unreported` instead of using the numerator as its own denominator.
- **Quiet level survives a reload** — the level lived on the in-memory session record, so every
  `session/load` re-created it from the profile default; reopening a thread the user had switched
  to `quiet` replayed the thinking blocks and tool cards the level exists to hide. The level is
  remembered per session id in a small map next to the profile (`DSH_ACP_PROFILE_DIR`), restored
  when the record is built, and used by the history replay, so a reloaded thread comes back at
  the level it was last read at. A thread that never chose a level still starts from the
  profile/env default.
- **Public-surface guard** — `scripts/api-surface-check.mjs` read `fallback.model` as a member of
  the `agentDefaultModel` service (the alias tracker cannot see the `?.currentSelection?.()` call
  boundary) and failed CI on `main`; the read uses optional chaining throughout, and the guard is
  green again.

### Tests

- New `scripts/status-text-test.mjs` pins the readout's formatting (units, bar clamping, the
  totals fold, unknown facts) and `scripts/quiet-memory-test.mjs` pins the per-session map
  (restart survival, the 500-thread bound, corrupt and unreadable files, write failures).
  `status-text-test.mjs` was referenced by no CI step, so it had never run on a pull request;
  both are wired into the syntax check and the offline unit step now.
- Replay measured on a stored thread with 403 tool calls and 268 thinking chunks: `full` replays
  403 cards and 268 thought chunks, `quiet` replays 0 and 0. After a process restart with
  `DSH_ACP_QUIET=full` and the thread's remembered level at `quiet`, the replay is still 0 and 0
  while `configOptions.quiet` reports `quiet`; switching the thread back to `full` restores 403
  cards.

## [0.12.0] - 2026-11-24

The first release since 0.11.2 collects three changes: support for the dsh 0.2.2 line (and a
regression that line introduced into this bridge), a move to ACP SDK 2.x, and quiet mode. Each area
keeps its long-form record under [`docs/plans/`](docs/plans/); this entry is the release note.

### Added

- **dsh 0.2.2 line** — declared, booted and matrixed: `^0.2.2-rc.2` joins the peer range, the CI
  matrix gains a 0.2.2-rc.5 leg (node 24 only: 0.2.2 raises `engines.node` to `>=24.9.0`), and
  `scripts/compat-check.mjs` gains a `framesRegistry022` generation (cordis `~4.1.0`, include and
  loader `~1.1.0`). That line dropped `@deepseek-ai/dsh-tool-subagent-control/list-agents` at
  0.2.2-alpha.2 — the rows that name it killed every `session/new` on the line — so they are now
  version-gated on the running CLI's own manifest, read through `profileContext.installAnchor`.
- **Preset rows the line added** — `time-context` (a CLI dependency on every declared line),
  `tool-schedule` (0.2.1 on) and `tool-office` (0.2.2 on), each gated by the line that can resolve
  it; the two new gates fail closed, because a row a line cannot resolve fails the whole preset
  compose and the installer does not catch it. `tool-plugin-market` is deliberately not carried:
  upstream ships it `disabled: true`, so it would add a name to resolve and no behavior.
- **`notice` for the preset substitution** — a blank session composed under a substitute preset now
  also reaches clients that advertise `session.notices`, queued and flushed after the `session/new`
  response (a client cannot route a session notification for an id it has not received). The stderr
  line stays for older clients.
- **Quiet mode** — `quiet` config option, `/quiet full|quiet|summary`, and the `DSH_ACP_QUIET`
  profile/env default. `full` is the default and matches the previous output; `quiet` drops thinking
  chunks and per-call tool cards; `summary` folds each turn into one collapsed `Worked · N tools`
  card. ACP has no retract primitive, so the level filters at emission time, replay paths included;
  a call that needs approval is materialised just in time, with its full subject, and always
  receives its close-out.

### Changed

- **ACP SDK 1.3.0 → 2.9.1** (schema v1.20.0 → v1.34.0) on the same v1 wire protocol. 2.0 deleted
  `AgentSideConnection` and the `Agent` interface, so the server is rebuilt on
  `agent().onRequest(…).onNotification(…).connect(stream)` with outbound calls on the connection's
  client context. The import is `@agentclientprotocol/sdk/unstable` because 2.x moved the
  `configOptions` fields on `session/new|load|resume` out of the stable v1 entrypoint.
- Elicitation now rides the stable `elicitation/create` request (`unstable_createElicitation` is
  gone).
- An unknown session id answers `-32002` with `data.sessionId` (`RequestError.sessionNotFound`)
  instead of `-32602`, so a client can drop a stale thread instead of retrying a request that cannot
  succeed.

### Fixed

- **`ask_user_question` on 0.2.2** — that line mounts `userQuestions` after this plugin, so the
  boot-time capture was `undefined` and both the elicitation-backed tool and its answerer were
  skipped; the model then called the harness's own row, which has no UI answerer under ACP, and
  every question failed with `NO_PROVIDER`. The service is resolved on demand now.
- `scripts/cancel-cause-test.mjs` scans `agent.cancel(` (the new handler chain's
  `handlers.cancel(params)` was being counted as a call site), and `scripts/api-surface-check.mjs`
  requires an identifier boundary so `request.questions.map` no longer reads as an alias member.

### Tests

- `scripts/acp-smoke-keyless.mjs`: 36 checks, including the four preset gates, the notice and its
  ordering, `-32002` with `data.sessionId`, and the peer-gate skip line.
- New: `scripts/preset-gate-test.mjs` (every anchored `!!js` gate against every declared line),
  `scripts/service-order-test.mjs`, `scripts/lib/acp-client-adapter.mjs` (the two SDK-driven
  harnesses keep their mock-editor objects), `scripts/quiet-test.mjs`,
  `scripts/quiet-switch-test.mjs` and `scripts/acp-quiet-demo.mjs`.
- Re-verified on 0.2.1-rc.2 and 0.2.2-rc.5 — keyless smoke, `acp-client-tools` (editor fs,
  terminal, permission, elicitation), `acp-resume-test`, `acp-mcp-test`,
  `acp-message-fallback-test` — and on the `alpha` line 0.2.3-alpha.2.

## [0.11.2] - 2026-11-04

A context attachment can no longer take a whole session down: the editor caret/selection block is
folded into the prompt instead of being refused. Patch release under this repo's policy: tag and
npm only, no GitHub release.

### Fixed

- An embedded text `resource` block is converted into the user message instead of failing the turn
  with `-32602`. JetBrains' ACP client sends the editor caret/selection that way even though the
  bridge advertises `embeddedContext: false`, and it treats a failed `session/prompt` as
  unrecoverable — it kills the agent process and reconnects — so one context attachment ended the
  session (#19). The payload is inlined behind a `<context ref="…" mimeType="…">` tag: the tag marks
  provenance, so the model reads the body as reference material rather than as instructions. The
  binary (`blob`) half of the same union is still refused by name, and that refusal happens in the
  admission scan — before an image earlier in the prompt can be committed to the attachment store,
  the invariant the 0.11.0 image work established.
- `displayText` uses the URI leaf (`@sample.py`) instead of the full `file://` URL, which used to
  reach session titles and transcripts.

### Tests

- The keyless smoke drives a `/status` prompt with a `resource` attached: the text block must not
  reject, the binary one must still return `-32602`, and the session must keep answering
  afterwards. The codec unit tests pin the fold, the blob/malformed refusals, the no-orphan
  ordering, and text/image alternation around an image.
- The 0.1.6-alpha.2 CI cell now resolves its dependency tree as of 2026-11-01. The 2026-11-04
  `@deepseek-ai/cordis` 4.1.0 / plugin-* 1.1.0 release broke that line's preset mount on any fresh
  install (host-side: a clean checkout reproduces it, and 0.1.7+ boots fine), which had made the
  cell red for a reason that was never this bridge.

## [0.11.1] - 2026-10-22

Token-level streaming becomes the default, and a model pick that cannot route now says why — and
leaves the session alone. Patch release under this repo's policy: tag and npm only, no GitHub
release.

### Changed

- `streamDeltas` now defaults to `true`: the reply and the model's thinking reach the client while
  it is still writing, coalesced on the 75 ms timer, instead of holding every block until it
  commits. A bridge that paints nothing until a block lands reads as hung on every long reply,
  while what block buffering bought — hiding a retried attempt's abandoned partial — is both rare
  and now visible instead. The trade-off is unchanged, only its default: text already sent cannot
  be unsent, so a mid-block retry (or a cancel) keeps the partial it delivered and a visible
  `_[stream interrupted — retrying]_` marker separates it from the retried attempt. Set
  `streamDeltas: false` on the acp-enhanced row, or `DSH_ACP_STREAM_DELTAS=false` in the profile's
  environment, for the older block-granularity behaviour.

### Added

- `DSH_ACP_INCLUDE_ALL_PROVIDERS=true` lists every provider the `llm` service has registered in
  the model dropdown, not only the routed one (issue #7). The knob existed but was documented and
  unreachable without hand-editing a profile patch; it is now wired on the shipped row next to the
  other `DSH_ACP_*` route variables. Still off by default — a provider without a usable credential
  still appears and picking it parks the session on a route that cannot dispatch — and both
  READMEs state that cost.

### Fixed

- A model selection that cannot route now surfaces as ACP **invalid params naming the route**
  instead of the generic wire internal error (issue #7 item 3; PR #10 by @luckzylp). Picking an
  unroutable `provider/model` reports `Invalid params: cannot switch to <route>: …` and leaves the
  session on the route it had; `/model <route>` reports the same reason as command text instead of
  throwing. @luckzylp is credited in `contributors`.
- The keyless boot smoke pins two wire contracts that could otherwise regress in silence:
  `session/load` must keep returning both `configOptions` and `modes` (issue #13), and an
  unroutable model must answer `-32602`, not `-32603`.

## [0.11.0] - 2026-10-22

dsh **0.2.1** support. Nothing was widened — `^0.2.0-rc.2` already contained `0.2.1-rc.2` — and
no `lib/` line changed: the release names the line, boots it in CI, and drops
`@deepseek-ai/dsh-invariants`. Migration record:
[`docs/plans/2026-10-18-dsh-0.2.1-support.md`](docs/plans/2026-10-18-dsh-0.2.1-support.md).

`dsh` 0.2.1 (an RC line, and — as of the registry change on 2026-10-19 — the line `latest`
installs as well as `next`) adds two things a user can see, and needs nothing from this bridge to
get either. The first is host-side **DeepSeek search and fetch**: the harness's `dsh-base` bundle
— the layer this bridge's own bundle extends — now registers a `web-deepseek-api` row, which
serves `web_search`/`web_fetch` through DeepSeek's dedicated Search and Fetch endpoints instead
of a full auxiliary model request. It takes its credential from `DEEPSEEK_API_KEY` and is
selected in the harness's own web-search settings; no row, peer or import of this bridge's is
involved, and it changes nothing about an existing profile's web-search configuration until that
switch is used. The second is UI-only: a new client plugin labels the 1017 checkpoint in the
model picker, and it is wired into the **web/desktop** bundle layer, so an ACP profile does not
load it at all.

Everything this bridge links against is unchanged: across the packages it imports, 0.2.1
differs from 0.2.0 by `package.json` versions alone, the agent-preset roster keeps the
registry-and-declaration shape 0.1.7 introduced, and the generation gate in `cordis.patch.yml`
(`minor > 1`) already classifies 0.2.1 as a registry-roster line. So this release is a
declaration change plus its evidence:

- every `@deepseek-ai/dsh*` peer gained `|| ^0.2.1-rc.2`. That alternative **narrows nothing**:
  the caret ceiling for `^0.2.0-rc.2` is `<0.3.0-0`, which already contains `0.2.1-rc.2`. It is
  declared anyway, because the range doubles as the list of lines the guard checks and
  `scripts/support-claim-test.mjs` requires **every** alternative to have a CI matrix version
  and a link-check generation — naming the line is what puts a boot behind it;
- `@deepseek-ai/dsh-invariants` left `peerDependencies` **and** `devDependencies`. It was always
  a version-tracking peer (never imported by `lib/`, never a patch row), and upstream stopped
  publishing it at 0.2.0-rc.2, so the 0.2.1 closure does not carry it. Keeping the declaration
  would have made pnpm install a package the line does not have — the failure mode 0.10.0
  documented for the ≤ 0.1.6 roster package;
- a fourth `compat-check` generation (`framesRegistry021`) pins the 0.2.1 set with
  `dsh-invariants` **absent**, so the link check describes the closure the line actually
  resolves instead of the previous line's;
- the boot matrix and the link check cover four lines, and the canary's comment records which
  dist-tag carries which line;
- one behavioural caveat is **documented, not fixed**: the four preset declarations this bridge
  inlines are its own copy of the host's compositions, and 0.2.1-rc.2 rewrote all four of them
  upstream — it dropped `persona.config.suffix` and the subagents' `backgroundMode`, added
  `time-context`, `tool-schedule` and `tool-plugin-market` to `standard`, a `compaction` group and
  `tool-fs` to `minimal`, and reworded the plan-mode section. The copy **mounts** on 0.2.1 (the
  keyless smoke opens a session, which composes the default preset), but mounting is all that
  proves: the suffix it still carried was not merely stale, it killed every turn on that line (see
  Fixed below), while `backgroundMode` and the added rows stay unadopted — so a 0.2.1 ACP session
  composes the **0.2.0** set: no `time-context`, no `tool-schedule`, and the older plan-mode text.
  Adopting the rest needs per-line declarations, because two of the added rows name packages that
  exist on 0.2.1 only while the install path resolves every row name on every declared line — see
  `docs/plans/2026-10-18-dsh-0.2.1-support.md` §2.3 and §7.

Verification has the same shape as 0.10.0's and leaves the same two gaps to the maintainer:
the model-backed legs and a real Zed session. Measured locally for this release: the five
offline guards (this release adds `scripts/docs-claim-test.mjs` to the four), the link check
across all four generations, the install path, the doctor and the keyless boot smoke on
0.2.1-rc.2 — see `docs/plans/2026-10-18-dsh-0.2.1-support.md`, §5.

### Fixed

- **The inlined presets sent `{{cwd}}`, which 0.2.1 no longer accepts — every turn died.** The
  rosters carry `dsh-persona` rows, and on the 0.2.1 line `dsh-agent-loop` registers only
  `provider` and `model` as prompt variables (`cwd` was registered through 0.1.7). Interpolation
  is strict, so any session composed from the bridge's inlined `standard` / `ptc` / `cordis`
  rosters failed prompt assembly with `unknown prompt variable "{{cwd}}"` before the first model
  request: the boot was fine and the mount was fine, every turn failed. The three persona rows now
  carry the model prefix only, as upstream 0.2.1's own preset files do. `profile/cordis.yml` —
  the hand-rolled reference composition — drops the same clause from its spine persona. This is
  the one row of the §2.3 preset table that was never a fidelity gap, and the only upstream
  preset change this release adopts.

  Where the directory comes from is line-dependent, and this release does not pretend otherwise:
  `dsh-agent-loop` still registers `cwd` on 0.1.6-alpha.2, 0.1.7-rc.2 and 0.2.0-rc.2, but none of
  those lines' `dsh-base` bundles carries a `working-directory` row, so a **single-root** session
  there no longer learns its directory from the prompt. Multi-root sessions keep it through this
  bridge's own `acp:workspace-roots` context, which is empty for a single root; only 0.2.1
  supplies it host-side (`Current working directory: …`). Kept unconditional rather than
  version-gated: three `!!js` probes on the boot path for one sentence is the worse trade, and
  the model can still read its directory with `pwd`.

  This also explains why the fix is urgent rather than tidy. `latest` now installs this line, and
  the published 0.10.0 both admits it through its peer range (`^0.2.0-rc.2` contains
  `0.2.1-rc.2`) and still ships the suffix — so a default install of the published bridge fails
  its first turn on the line npm hands out by default.

## [0.10.0] - 2026-10-01

dsh **0.2.0** support, and the **floor raised to `0.1.6-alpha.1`** (0.1.5-rc.2 is dropped — its
boot smoke never passed on GitHub's runners). Adds the guard that keeps the declared range, the
CI matrix and the link-check generations in agreement. Migration record:
[`docs/plans/2026-09-30-dsh-0.2.0-support.md`](docs/plans/2026-09-30-dsh-0.2.0-support.md).

`dsh` 0.2.0 (RC line; no stable release yet) is a **client/UI release**. Everything this bridge
imports is unchanged apart from versions: the harness packages it links against differ from
0.1.7-rc.2 by `package.json` alone (the audit covers ten packages), `@deepseek-ai/dsh-session`
adds one export (`ToolCallRecovery`, the upstream fix for "a tool-scheduling failure left the
conversation unable to continue"), and the two generated catalogs gained `ctx.otel` and
`ctx.productAnalytics` with **no removals** — 0 services and 0 events disappeared.

What did change is the host's **peer gate**, and that is what this release is about:

| | ≤ 0.1.7 | ≥ 0.2.0 for a bridge that stops at 0.1.7 |
|---|---|---|
| `dsh plugin add` of the bundle | installs | hard **`incompatible-version`** failure, offering an exact-version exemption |
| boot of a profile carrying it | the bundle loads | the CLI **drops the bundle's entire patch layer** and prints one stderr line: `dsh: skipping profile bundle "dsh-acp-enhanced": … peerDependencies {…}` |
| the launcher's own warning | — | *nothing*: the old helper's ceiling was never given semver's `-0`, so it reported `0.2.0-rc.2` as supported while the host had already discarded the bridge |

Five things were fixed, none of them in `lib/`:

- every remaining `@deepseek-ai/dsh*` peer gained `|| ^0.2.0-rc.2`; the gate checks the *running
  version* against every declared range, so one unwidened entry is enough to lose the bundle;
- `@deepseek-ai/dsh-agent-presets` was **removed** from `peerDependencies`. It is the roster of the
  ≤ 0.1.6 lines and has no release past 0.1.6, so declaring it made pnpm pull it into every 0.2.0
  profile — and the *install* path checks more than the manifest: `bundleComponentManifests`
  resolves every row `name` in the bundle's patches and runs the same gate on each resolved
  package, so that unused 0.1.6 package made the installation fail with `incompatible-version` even
  after the range was widened. That rejection is about what is being *installed* (the added package
  and whatever its own rows and peers resolve to); a profile that merely still carries an
  incompatible third-party member draws a warning and stays installed, denied at startup until it
  is upgraded, removed, or granted an exemption (measured; see the migration record
  `docs/plans/2026-09-30-dsh-0.2.0-support.md`, §5 row 23). The row itself stays (it is generation-gated off on every later
  line) and still resolves from the running CLI's own closure — which is exactly how the sibling
  `@deepseek-ai/dsh-agent-preset-registry` row has worked since 0.9.1. Measured across the lines:
  the legacy package resolves from the 0.1.6 install and not from 0.1.7 or 0.2.0, which
  is why 0.1.6 still logs the *legacy* roster's `preset "…" not found` while 0.1.7/0.2.0 log
  the registry's `Unknown agent preset`;
- `scripts/lib/dsh-version.mjs` now expands a caret ceiling to `<x.y.0-0`, matching
  `semver.satisfies(…, { includePrerelease: true })`, so a prerelease of the ceiling version
  (`0.2.0-rc.2` against `^0.1.7-alpha.1`) is correctly *outside*; the doctor's failure message
  distinguishes "too old" from "unverified line";
- `scripts/support-claim-test.mjs` (new, blocking CI) asserts that the declared range, the CI
  boot matrix, the `compat-check` generations and the helper all agree, that the helper matches
  npm's semver on every line edge, and that **every declared peer is also a devDependency** — the
  pinned closure `lib/` links against. That last check is what keeps a line-gated row package from
  creeping back into `peerDependencies`;
- the **doctor and the launcher** report it. `acp-doctor.mjs` classifies a skipped bundle as
  `LAYER manifest-gate` when that is why the boot is down (a crash signature outranks it, and a
  boot that still opened a thread reports `DEGRADED <n> inactive items` — a skipped third-party
  bundle is a missing capability, never a boot failure: measured on a profile whose user layer
  configured the skipped bundle's entry, the boot answered `initialize`, opened a thread and
  carried a prompt to the model call), and its `FIX` splits *this bridge* from
  *a third party*; the launcher translates the same stderr line to `dsh-acp-zed: MANIFEST-GATE …`
  without spending its one fatal hint on it, which matters because that line is the only failure
  class that is not a stack trace — the boot continues without the bundle, so nothing else in the
  log says anything is wrong.

Both gate paths are covered by the smoke and the CI matrix: the install path is what `dsh plugin
add` exercises on every declared line, and `scripts/acp-smoke-keyless.mjs` asserts that a boot's stderr
carries no `skipping profile bundle` line.

The generation gate in `cordis.patch.yml` needed no new boundary: `minor > 1` already classifies
0.2.0 as a registry-roster line, and each of the four inlined preset declarations carries the same
`config` subtree as `@deepseek-ai/dsh-web-app@0.2.0-rc.2`'s (the declaration row itself adds this
bridge's `disabled` generation gate and its display metadata).

**Third-party bundles gate themselves.** A third-party bundle whose declared peers stop at
0.1.x is skipped on a 0.2.0 profile until its publisher widens its own range — this
package cannot fix that. What a skip costs is that bundle's capability, not the profile. On a profile built by
the 0.1.6 CLI (bridge + such a bundle; `RESULT READY` on 0.1.7-rc.2) and booted by
0.2.0-rc.2, an independent ACP probe answered `initialize` in ~0.5 s, stayed alive, opened a
`session/new` thread and carried a `session/prompt` as far as the model call — with an empty user
layer **and** with a user row that configures the skipped bundle's entry,
i.e. the shape the "another row depends on it" story needed. `scripts/acp-doctor.mjs` reports
exactly that: `BOOT OK` + `DEGRADED <n> inactive items`. It prints `LAYER manifest-gate` only when
the boot really is down for a skip, which for this bridge means the *self*-skip (no handshake at
all), and its `FIX` splits the cases instead of telling you to upgrade this bridge when the skipped
bundle is someone else's. Upstream also takes an exact-version exemption when a bundle has no
release for this line: `dsh plugin allow-version <pkg@ver> --dsh-version <exact> --accept-risk
--profile <p>` — measured to lift the skip, with the boot still settling; granting it is accepting
the crash/data-loss risk the warning names, and whether that bundle's code works on this line is
exactly what stays unverified.

## [0.9.1] - 2026-09-25

dsh **0.1.7** support: the agent-preset roster was repackaged upstream, so the bridge ships
both shapes (generation-gated rows) and inlines the four preset declarations. Migration record:
[`docs/plans/2026-09-24-dsh-0.1.7-support.md`](docs/plans/2026-09-24-dsh-0.1.7-support.md).

`dsh` 0.1.7 **repackaged the agent-preset roster**. `@deepseek-ai/dsh-agent-presets` (which
bundled the standard/ptc/minimal/cordis compositions and prepended them as a read-only
`system` root) has no 0.1.7 release at all; that line ships
`@deepseek-ai/dsh-agent-preset-registry` plus one `@deepseek-ai/dsh-agent-preset` declaration
row per preset. Three surfaces moved, and the bridge absorbs all three without dropping a
supported line:

| Surface | ≤ 0.1.6 | ≥ 0.1.7 | What the bridge does |
|---|---|---|---|
| roster row | `@deepseek-ai/dsh-agent-presets`, `config.default` | `@deepseek-ai/dsh-agent-preset-registry`, `config.default` | both rows ship; each is `disabled` by a generation gate, so exactly one activates (they provide the same service name, and a second `provide` would throw). Both resolve from the running CLI's own installation — neither is a `peerDependency` of this package, and 0.10.0 removed the legacy one for exactly that reason (see below) |
| shipped presets | bundled inside the roster package (`system` root) | one `@deepseek-ai/dsh-agent-preset` declaration each — whoever wants them ships them (`@deepseek-ai/dsh-web-app` ships `presets/*.patch.yml` layers) | the four declarations are inlined into `cordis.patch.yml` verbatim from the web-app bundle (MIT, 0.1.7-rc.2), with the display metadata the old roster's per-preset `preset.yml` carried added back — 0.1.7 publishes no `name` for a shipped id |
| mountable resolution | private `presets.resolveMountable(id)` | `presets.resolve(id)` returns a broken row on purpose; every mounting path refuses it *after* resolution | member probe: `resolveMountable` when present, otherwise `resolve()` plus the row's own `broken` reason |

The gate reads the **identity of the installation that is booting**: it opens
`profileContext.installAnchor` — the running CLI's own `package.json` — and its `version`
decides the shape (the registry roster starts at 0.1.7 on the 0.1.x line). `profileContext`
does not exist on the older lines at all (`≤ 0.1.6`), which is itself the answer, and
anything unreadable or unclassifiable keeps the older row. `!!js` expressions are evaluated `with (ctx)` over the
loader context plus globals, so the version has to be read rather than queried — nothing in
scope exposes it.

A resolver probe (`ctx.pluginPackages.packageOf(…, <profile URL>)`) was the first attempt and
is **wrong for a `link:`-installed bridge**: that resolution runs from the profile and reaches
the *linked checkout's* own tree, so a dev checkout carrying 0.1.7 packages made a 0.1.6 host
believe the registry was present — it disabled the working roster row and then failed to
import five 0.1.7 rows (`agent-preset-registry: failed to import`). The installation anchor
has no such reach: it is a fixed path inside the running CLI, independent of the profile, the
link targets, and the layout (npm flat or pnpm strict). Nothing here can fail a boot — the
worst case is the graceful degradation 0.1.7 had before this release (`agent_preset` simply is
not offered).

`DSH_ACP_PRESET`, the `agent_preset` config option and `/preset` behave the same on every
line.

### What 0.1.7 changes about a large session store

Reading a stored session log got much more expensive on 0.1.7 (~217ms per log against
~9ms on 0.1.5), and `session/list` needs one title per stored session. Before this fix the
list asked for a `stat()` **and** a full decode per session, so a store of a few hundred
sessions made the call take ~60 seconds — past the client's 30-second wire timeout, which
left the session sidebar empty. It was invisible to a scratch profile: a fresh home has too
few sessions to notice.

The list now takes the size and revision of every session from a single store pass and
decodes only as many logs as a short budget allows, **most recently updated session first**
(that is the order the sidebar shows). Whatever the budget does not reach keeps resolving in
the background and arrives as `session_info_update`, and titles are cached by revision, so a
re-list is a map lookup. Measured on a real 302-session store: 60s → 2.7s per call, with the
rest of the titles arriving as they resolve. `DSH_ACP_LIST_BUDGET_MS` tunes the budget
(default 2500).


### Upgrading to 0.1.7

Two things outside this package to check, both silent when wrong:

- **every third-party bundle** must have a release built for the line. An older release may
  import `SettingsProvider`, which 0.1.7's `dsh-settings` replaced with `SettingsForms`; the
  entry fails to import, the loader continues, and that capability is simply gone.
  `scripts/acp-doctor.mjs` now reports a
  degraded boot (`RESULT DEGRADED` with the entry names, exit 1) instead of `RESULT READY`.
- **user-authored presets** in `$DSH_HOME/.agent-presets/` are no longer discovered — see
  [Your own presets](README.md#your-own-presets).

## [0.9.0] - 2026-09-19

**Breaking.** Declared-surface-only rewrite: floor `0.1.5-rc.2`, `session/delete` removed, the
launcher no longer rewrites `DSH_HOME`. Migration record:
[`docs/plans/2026-09-20-public-api-only-migration.md`](docs/plans/2026-09-20-public-api-only-migration.md).

| Change | Effect | If it bites |
|---|---|---|
| floor raised to dsh **≥ 0.1.5-rc.2** | older hosts fail at mount time with a named error instead of degrading silently | upgrade the CLI (`npm install -g @deepseek-ai/dsh@0.1.5-rc.2`), or stay on the `feat/dsh-0.1.3-plus-support` branch for ≤ 0.1.2-rc.1 |
| **`session/delete` removed** | the ACP capability is no longer advertised and persisted sessions are never deleted — the harness declares no public persistence delete | the files stay under `$DSH_HOME/sessions/<slug>/<id>/`; remove them by hand if you must. An upstream issue tracks a public delete API |
| the launcher **no longer rewrites `DSH_HOME`** | the ACP profile boots inside the home the launcher was started with (`${DSH_HOME:-$HOME/.dsh}`), sharing credentials, settings, sessions and presets with `dsh web` | used the old implicit `~/.dsh-acp`? Point the launcher at it explicitly (`"DSH_HOME": "<home>/.dsh-acp"` in Zed's `agent_servers.env`) or migrate back to the shared home |
| the `assistant/chunk` seam is gone | live streaming is `agent/assistant-stream` only (the floor carries it) | upgrade the CLI; a host that streams nothing is still covered by the committed `assistant/message` fallback |

## [0.8.x] - unreleased

The 0.1.3+ live-stream seam and the 0.1.5 persistence-handle API. Never published; superseded
by 0.9.0.

## [0.7.0] - 2026-09-04

Runtime probing of both harness generations (≤ 0.1.2-rc.1). Earlier versions predate this
changelog.
