# lucid

A step-through web UI for [opencode](https://opencode.ai) v2. One model call per input;
you release the next one. Reasoning, tool input and tool output are shown as they are.

![one round per click](docs/screenshot.png)

Sibling of `cute-pets`, far smaller scope: no slash commands, no sharing, no themes.

## What it does

- **One model call per click.** The agent thinks, calls tools, and its call ends there.
  Lucid cuts the *next* call the moment it starts, so nothing else is added to the
  context. `▶ resume` releases the following call as an empty synthetic input — no fake
  user message appears, and no word of instruction either.
- **No cap, nothing injected.** opencode prepends a `CRITICAL - MAXIMUM STEPS REACHED …
  Respond with text only … this constraint overrides ALL other instructions` message to
  every call that reaches `agent.steps`. A cap therefore changes what the model *thinks*,
  not only when it stops. Lucid sets no cap and tells the model nothing: every call is an
  ordinary one, with tools live.
- **The cut row is dropped.** The call lucid stops leaves an assistant row holding the
  first tokens of a thought nobody finished. It is reverted before you can release again,
  so the next call reads only finished work — measured, leaving it made the model decide
  the user's message had been "cut off".
- **Stop after each round** is a checkbox. On (default): you drive. Off: after each held
  round lucid asks the model a transient `MORE`/`STOP` question through the session
  context and releases the next call while the answer is `MORE`, up to 12 rounds. It
  never starts a round the model has finished: an ended round cannot be resumed.
- **Stop** interrupts a running call. Tools already called keep their results; the empty
  aborted row is shown as a thin `cut` marker.
- **Cut here** drops a row and everything after it (`revert/stage` + `commit`,
  `files:false`), leaving the working tree alone.
- **Edit anything** — your message, the agent's reply, its reasoning, a tool or MCP
  result. v2 has no route that edits history in place, so lucid exports the transcript,
  changes one row, imports it as a fresh session, and drops the old one. Files are never
  touched by an edit. An open editor keeps its draft through every poll and event.
- **Raw transcript** — `user`, `assistant`, `synthetic`, `model-switched`, `idle` rows;
  tool blocks show full input and full output; errors in red.

## Requirements

- Windows with WSL2, a distro that has `opencode` **v2** (verified with 2.2.6)
- Node ≥ 22 on Windows (no dependencies)
- A provider credential already configured for opencode

## Run

```
node src/main.mjs                       # workspace defaults to C:\projects
node src/main.mjs --workspace C:\projects\3rts --port 4281
```

Open http://127.0.0.1:4281. lucid starts its own `opencode serve` inside WSL for the
chosen workspace, with its own generated password and its own agent, so nothing is
written to your `opencode.json`. Pick the model in the header — the list shows which
provider each entry bills to.

The workspace can be given as either path (`C:\projects\x` or `/mnt/c/projects/x`); lucid
normalises it. Windows paths go through 9p, which is slower per file operation than a
distro-local path.

## How a round is built

`OPENCODE_CONFIG_CONTENT` defines one extra primary agent, and nothing else:

```json
{"agent":{"lucid-step":{"mode":"primary","description":"one model call per input"}}}
```

No `steps`, no system prompt. Lucid watches `session.step.started` per execution and, on
the second call, sends `POST /api/session/{id}/interrupt` — at that point the first call's
tool results are already settled, because opencode only starts the next step once they
are. The call it cut is reverted away (`revert/stage` + `commit`, `files:false`), and the
round ends. Releasing the next round is an empty synthetic input: the interrupted
execution resumes where it stopped, with no added words. If the round ended by itself —
the model stopped calling tools — there is nothing to resume, so the button is not offered
at all. A `continue` nudge would be a word the model then reasons about ("The user says
'continue'…") instead of simply continuing, which is the whole thing the cut avoids.

A round where the model finishes before the interrupt lands (very fast second call, well
under a second) simply runs as a normal turn; lucid logs `hold missed` and moves on.

## Layout

```
src/main.mjs    boot, prefs (data/state.json), listener
src/runner.mjs  WSL spawn/kill, password, agent config
src/v2.mjs      opencode v2 client (Basic auth, SSE)
src/rounds.mjs  when to cut a round, what input releases the next
src/rewrite.mjs pure transcript transforms: edit a row, regenerate ids
src/server.mjs  lucid's HTTP surface, SSE fan-in, hold + auto-round decisions
ui/             single page, no build step
test/           node --test
```

Tests: `npm test` (10 cases: path mapping, quote safety, every edit kind, id
regeneration, round hold/release rules, busy derivation).

## Known limits

- v2 only. A `/global/health` server (v1) is not supported.
- A held call is paid for up to the moment the interrupt lands, in tokens and in a
  round-trip; there is no cheaper way to stop opencode between two calls.
- The permission strip is wired (`/api/permission/request` + `reply {decision}`) but has
  not been exercised against a request, because the default v2 config auto-allows the
  tools used here.
- An edit always creates a new session id; the old session is deleted, so its transcript
  goes away with it. The API has no message mutation route (two GETs and nothing else),
  so this is the only shape an in-place edit can take short of patching opencode's own
  store.
- Editing reasoning changes the archive; whether a provider is re-sent edited reasoning
  was not verified.
