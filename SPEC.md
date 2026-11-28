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
{"agent":{"lucid-step":{"mode":"primary","description":"one model call per input"}}}
```

No `steps` and no system prompt, deliberately. With `steps` set, opencode appends a
`CRITICAL - MAXIMUM STEPS REACHED ... Respond with text only ... this constraint
overrides ALL other instructions` assistant message to every call that reaches the cap,
and sets `toolChoice:"none"` — the model's second call is then a forced summary, not a
thought. Lucid holds the round from outside instead (next section).
Change workspace = restart the server; recent workspaces in `data/`.

Workspace paths: the folder picker accepts either form and normalises on the lucid side -
`C:\projects\x` -> `/mnt/c/projects/x`, `/home/user/x` kept as is. No hard choice between
"fast" and "my existing repos": `/mnt/c` is slower per file operation through 9p, so the
header shows the resolved WSL path and hints when a workspace sits on a Windows drive.

Verified: `OPENCODE_SERVER_PASSWORD` is honoured by 2.2.6 - a server started with a
chosen password answers 200 for it and 401 for a wrong or missing one. So lucid sets its
own credential, generates it per run, and never has to parse stdout or `service.json`.

## Round mechanics (measured on 2.2.6)

- One input -> `session.step.started` ... `session.step.ended{finish,tokens}`. A step runs
  its tool calls *inside* itself: `session.tool.success` arrives before
  `step.ended{finish:"tool-calls"}`, and only then does opencode schedule the next step.
- So a round is one step. Lucid counts `step.started` per execution and interrupts on the
  second one (plus, earlier, on `step.ended{finish:"tool-calls"}` as the trigger — the
  interrupt then meets the call it meant to cut in every measured run).
- The cut call leaves an assistant row `finish:"error"`,
  `error:{type:"aborted",message:"Step interrupted"}` holding its first tokens. Lucid
  reverts it away (`revert/stage` at that messageID, `files:false`, then `commit`), which
  also drops the trailing `idle{outcome:"interrupted"}` row. It keeps `busy` true until
  the revert has settled, so a fast click cannot race it.
- Release the next round: `POST /api/session/{id}/synthetic {text:"", description,
  resume:true}`. Empty text on purpose: the interrupted execution resumes with no added
  words in the context. Measured: the model continues its own work; with a partial row
  left in place it instead decided the user's message had been "cut off".
- A round that ended by itself (`execution.succeeded`, the model stopped calling tools)
  has nothing to resume: `POST /api/next` answers `{released:false}` and the ui hides the
  button. No `continue` nudge is ever sent — it would sit in the context as a word the
  model reasons about instead of continuing, which is the artifact this design removes.
- A second call fast enough to finish before the interrupt lands (~<1s) runs as an
  ordinary turn; lucid logs `hold missed` and the round is simply two calls.
- Cost: one model call per click, plus the aborted call up to the interrupt.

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
