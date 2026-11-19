# lucid - a step-through web UI for opencode v2

A small browser client for a local `opencode serve` (v2, 2.x). Built for **stepping**:
one input buys one round of thinking + tool calls, the agent stops, and you release the
next round with a click. Reasoning, tool input, and tool output are shown as they are.

Sibling of `cute-pets` (`C:\projects\cute-pets`); same stack, far smaller scope.
Target surface: **v2 only** (WSL, 2.2.6). v1 is deliberately out of scope.

## Scope

In:
- one workspace (a WSL directory), one server owned by lucid
- transcript that renders every row and content item verbatim
- send a message
- cut history at a row, rewrite a row, branch a session
- release the next round without typing anything
- "stop after each round" checkbox (default on)
- stop a running round
- answer tool approvals (otherwise step mode deadlocks)

Out: slash commands, model/agent pickers, sharing, themes, mobile layout.

## Stack

- Node >= 22, **zero runtime dependencies**, ES modules
- `src/` server + `ui/` static single page, no build step, no framework
- lucid talks to v2 with HTTP Basic (`opencode:<password>`); browser talks only to lucid

## Architecture

```
browser  --HTTP+SSE-->  lucid  --HTTP+SSE (Basic)-->  opencode serve (lucid-spawned, WSL)
                          +-- data/state.json (workspace, recents, prefs)
```

Spawn (from Windows):

```
wsl.exe -d <distro> -- bash -lc 'cd <workspace> && OPENCODE_CONFIG_CONTENT=<json> \
    OPENCODE_SERVER_PASSWORD=<generated> opencode serve --port <free>'
```

`OPENCODE_CONFIG_CONTENT` carries the step agent, so nothing is written to the user's
`opencode.json`:

```
{"agent":{"lucid-step":{"mode":"primary","steps":2,
  "system":"You run in stepped mode: each input grants one round of tool calls, then a
            second call to report. Never mention step limits or disabled tools; say in
            one or two lines what you just did and what you would do next."}}}
```

`steps: 2` because v2 counts *model calls*: call 1 = thinking + tools, call 2 = the report.
Change workspace = restart the server; recent workspaces in `data/`.

Workspace paths: the folder picker accepts either form and normalises on the lucid side -
`C:\projects\x` -> `/mnt/c/projects/x`, `/home/user/x` kept as is. No hard choice between
"fast" and "my existing repos": `/mnt/c` is slower per file operation through 9p, so the
header shows the resolved WSL path and hints when a workspace sits on a Windows drive.

Verified: `OPENCODE_SERVER_PASSWORD` is honoured by 2.2.6 - a server started with a
chosen password answers 200 for it and 401 for a wrong or missing one. So lucid sets its
own credential, generates it per run, and never has to parse stdout or `service.json`.

## Round mechanics (measured on 2.2.6)

- One input -> `session.step.started` ... `session.step.ended{finish,tokens}`; if that
  step called tools, a second step follows with tools disabled and is the report.
  If no tools were called, the round is a single step.
- Then `session.execution.succeeded` and an `idle` row. Nothing else runs by itself.
- Release the next round: `POST /api/session/{id}/synthetic {text, description,
  resume:true}`. It is stored as a `synthetic` row (thin line), not a user bubble.
  Verified after an interrupt: the model picked up retained tool results and answered
  without re-running anything.
- Stop a round: `POST /api/session/{id}/interrupt` -> `{interrupted:true}`. Tools already
  called keep their results; the transcript gains an empty assistant row
  `finish:"error"`, `error:{type:"aborted",message:"Step interrupted"}`, then
  `idle{outcome:"interrupted"}`. Lucid hides the empty row, shows a thin marker.
- Cost: two model calls per tool round. The report step re-sends full context (cache helps).

## Transcript rows (v2 shapes)

- `user` - top-level `text`
- `assistant` - `content[]` of `reasoning{text}`, `text{text}`, `tool{name, state{status,
  input, content[], error}}`, plus `finish`, `tokens`, `cost`, `error`
- `synthetic` - `text`, `description`
- `model-switched`, `idle{outcome, error}` - thin rows
- live events: `session.step.*`, `session.tool.input.started|ended`, `session.tool.called`,
  `session.tool.success|failed`, `session.text.delta`, `session.reasoning.delta`,
  `session.inbox.*`, `session.execution.*`, `session.idle`

## Changing a round

Nothing is editable in place; `message/{id}` is read-only and there is no part route.

1. **Cut** - `POST /api/session/{id}/revert/stage {messageID, files:false}` then
   `POST /api/session/{id}/revert/commit`. Rows from that message on disappear
   (measured 8 -> 1), files untouched with `files:false`. Then send the new text.
2. **Rewrite** - `GET /api/experimental/session/{id}/export` -> edit JSON ->
   `POST /api/experimental/session/import {info, messages, location}`. Works on
   `user.text`, `assistant.text`, `reasoning`, and `tool` content (MCP results included).
   Verified: schedule a fabricated `read` output and the model quotes and reasons from it.
   Requires regenerated `info.id` and fresh `msg_*` ids (missing -> 400, reused -> 500),
   and yields a **new session id**; the original remains unless deleted. Files are never
   touched by import.
3. **Branch** - `POST /api/session/{id}/fork {before: messageID}` copies history up to a
   point into a child session, so an edit experiment leaves the original intact.

Per row: user text -> cut+resend or rewrite; tool/MCP result -> rewrite only (or cut and
re-run the tool, which is a new result, not an edit); assistant text -> rewrite only;
reasoning -> rewrite only (whether the provider is re-sent edited reasoning is unverified).

## UI

One column, dark:

- header: workspace, session title, status dot, new session, recents
- transcript: `user` bubble; assistant blocks in order with `reasoning` (muted, full),
  `text` (markdown-lite: code fences + inline code), `tool` (name, status, full input
  JSON, full output in a scrollable `<pre>`, error in red); thin rows for `synthetic`,
  `model-switched`, `idle` (+outcome)
- row actions: **cut here** (and everything after), **edit & branch**
- footer: textarea (Enter sends, Shift+Enter newline), **stop** while busy,
  `[x] stop after each round`, **next round** when idle and stopped
- approval strip when a permission request is pending: tool, full command, once/always/reject

## Files

```
src/main.mjs       boot, port, static files, prefs
src/v2.mjs         client: sessions, messages, prompt, synthetic, interrupt, revert, export/import, fork
src/runner.mjs     WSL detection, free port, spawn/kill serve, auth handshake
src/server.mjs     HTTP routes for the UI + SSE fan-in
ui/index.html      markup
ui/app.js          state, render, events
ui/style.css
data/state.json    workspace, recents, prefs
test/              node --test: row rendering, event reducer, id regeneration on import
```

## Acceptance

1. `npm start` -> UI loads; no `opencode serve` left behind on exit
2. send "read package.json and tell me the name" -> one round with the tool call, then the
   report, then idle; `next round` continues without a user message appearing
3. checkbox off -> rounds chain automatically until the session reports done
4. stop mid-round -> tools keep results, thin "interrupted" marker, next round resumes
5. cut here -> later rows disappear, files unchanged, new prompt works
6. edit & branch -> fabricated tool output is what the model quotes next
7. bash approval -> strip appears, once -> tool runs
8. `opencode attach` to lucid's server shows the same transcript
