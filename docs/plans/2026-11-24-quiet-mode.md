# Quiet mode: fold the process without retracting the wire

Status: implemented on `feat/quiet-mode` (base `main` 0.11.2). No harness or client change.

## 1. The constraint that shaped the design

The request was "hide the process after the turn finishes". ACP cannot do that. A `tool_call`
update that reached the editor is an entry in the thread; the protocol has no delete, retract,
or group operation, and Zed owns the layout. The only agent-side lever is **whether an update
is sent at all** — so quiet mode is an emission policy, applied in the bridge before
`session/update`.

The protocol permits it: `tool_call` is a **SHOULD**, not a MUST
([ACP Tool Calls](https://agentclientprotocol.com/protocol/tool-calls)).

## 2. What Zed does natively (checked against `zed-industries/zed@main`)

| Behaviour | Evidence |
| --- | --- |
| Tool cards are collapsed by default; the content shows only when expanded or awaiting authorization | `is_tool_call_content_visible = expanded \|\| authorization_id.is_some()` in [entry_view_state.rs](https://github.com/zed-industries/zed/blob/main/crates/agent_ui/src/entry_view_state.rs) |
| Edit and terminal cards **auto-expand** (`expand_edit_card` / `expand_terminal_card`, both default `true`) | [thread_view.rs](https://github.com/zed-industries/zed/blob/main/crates/agent_ui/src/conversation_view/thread_view.rs#L1615), [agent.rs](https://github.com/zed-industries/zed/blob/main/crates/settings_content/src/agent.rs) |
| Thinking blocks default to `auto` (expand while streaming, collapse after); `thinking_display: "always_collapsed"` exists | [all-settings.md](https://github.com/zed-industries/zed/blob/main/docs/src/reference/all-settings.md) |
| A permission prompt applies its `toolCall` as an update before rendering, so it can be the card's *first* appearance | `upsert_wire_tool_call(subject.tool_call)` in [acp_thread.rs](https://github.com/zed-industries/zed/blob/main/crates/acp_thread/src/acp_thread.rs#L6904) |
| No client setting hides tool cards entirely | settings reference above; no collapsed/hidden key in the tool-call `_meta` |

Consequence: even at `full`, a turn costs one row per tool card (plus auto-expanded edit and
terminal cards). Quiet removes the rows; `summary` replaces them with one row per turn.

## 3. Levels

`lib/quiet.js` owns the policy; the bridge applies it while building notifications.

| Level | Thinking | Tool cards | Use |
| --- | --- | --- | --- |
| `full` | streamed | one per call (today) | debugging, auditing |
| `quiet` | dropped | dropped; an approval prompt materialises its card | reading the conversation |
| `summary` | dropped | one folded `Working · N tools` per turn; body lists calls with `✓ name · 1.2s` | default candidate |

Switches: the `quiet` config option (Zed footer **Process display**), `/quiet <level>`, and the
`DSH_ACP_QUIET` profile/env default. Unknown values are rejected by name (`/quiet nope`), and an
invalid env value warns on stderr then keeps `full`. (`off` and `default` are still accepted
aliases for `full`.)

What the level changes beyond those rows (measured on the live wire; the goal/todo
check ran `create_goal` + `todo_write` in one quiet turn: 0 cards on the wire, while
the session log kept `goal/change` and `todo/write`):

| Surface | `full` | `quiet` | `summary` |
| --- | --- | --- | --- |
| Thinking | streamed | hidden | hidden |
| Every tool card (edit / terminal / todo / goal / subagent / MCP) | one per call | hidden | one line in the turn card |
| File edit lands | yes | yes — `fs/write_text_file` still fires | yes |
| Terminal output | card + output | hidden, command still runs | hidden, command still runs |
| `todo_write` / goal cards | shown | hidden | one line |
| Permission prompts | shown | shown | shown |
| `ask_user_question` form | shown | shown | shown |
| Plan mode / usage telemetry | shown | shown | shown |
| Follow-along locations | yes | no | no |

Zed has no separate todo/goal panel for this bridge: those tools' cards are their only
visible surface, so hiding them hides task/goal progress too. The state itself is in the
session log, and a `full` replay brings the cards back. `summary` keeps a one-line trace
(`• todo_write`), which is enough to notice the step; the list itself is not shown.

## 4. Code map

- `Config.quiet` — [lib/index.js](../../lib/index.js) config schema.
- `configuredQuiet` — env/profile default, resolved once at apply.
- `makeRecord` — per-session `quiet`, `aggregate`, `approvalCards`.
- `emitToolCall` / `emitToolResult` / `finishAggregate` — live emission policy and the folded
  card lifecycle.
- `tool/call`, `tool/result`, `turn/start`, `turn/end` — stashing the original card for the
  approval path, aggregate reset/close.
- thought gates in `handleChunk` (`block-end`), `flushPendingDeltas`, `emitRetrySeamIfStreamed`,
  `emitMessageFallback`.
- `replayHistory` — quiet threads replay conversation only; `full` keeps the full replay.
- `approval/request` — at non-`full` levels, emit the full card and send the same fields as the
  prompt's `toolCall`, then let the result close it.
- `attachClientTerminal` — quiet keeps the terminal off the wire; the command still runs.

## 5. Verification

Real wire, same prompt, `deepseek-official/deepseek-v4-flash`:

```
node scripts/acp-quiet-demo.mjs --levels full,quiet,summary
full    3 tool calls executed · 3 cards · 1 thinking block · 25 updates
quiet   3 tool calls executed · 0 cards · 0 thinking       · 17 updates
summary 3 tool calls executed · 1 folded card              · 23 updates
```

The captures are `tmp/quiet-demo/capture-*.json` and the rendered comparison is
`tmp/quiet-demo/index.html`. Approval path: with `permission_preset=read-only` and a write
prompt, `quiet` produced one card, a `session/request_permission` subject with
`title: "Write approval.txt"`, `kind: "edit"`, `status: "pending"`, and a closing
`tool_call_update completed`.

Keyless checks:

```
node scripts/quiet-test.mjs          # level parsing, suppression table, folded card
node scripts/quiet-switch-test.mjs   # config option, /quiet, env default, invalid value
```

## 6. Remaining risks

- **Long tools look idle** at `quiet`: only the usage ring moves. `summary` is the mitigation.
- **`zed_terminal` output is hidden** at both quiet levels. The command runs; a command that
  needs interaction cannot be watched. Keep `off` for those turns.
- **Edited-file review** relies on Zed's `fs/write_text_file` path (the edit lands in the
  buffer and action log independent of the card); a live accept/reject check is still worth
  doing once on the installed build.
- **Other ACP clients** are untested; the default is `off`, so they are unaffected until asked.
- **Subagent threads** keep their own records; quiet applies per session, as intended.

## 7. Out of scope

- Making Zed hide already-rendered cards (needs a Zed change).
- A client-side "collapse all" action.
- Persisting the level across sessions (the config/profile/env default covers the common case;
  `/quiet` is session-local by design).
