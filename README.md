# lucid

A step-through web UI for [opencode](https://opencode.ai) v2. One round of thinking and
tool calls per input; you release the next round. Reasoning, tool input and tool output
are shown as they are.

![one round per click](docs/screenshot.png)

Sibling of `cute-pets`, far smaller scope: no slash commands, no sharing, no themes.

## What it does

- **One round per click.** The agent thinks, calls tools, reports, stops. `▶ next round`
  releases the next round as a `synthetic` input — no fake user message appears.
- **Stop after each round** is a checkbox. On (default): you drive. Off: lucid asks the
  model a transient `MORE`/`STOP` question through the session context and keeps going
  while the answer is `MORE`, up to 12 rounds.
- **Stop** interrupts a running round. Tools already called keep their results; the empty
  aborted row is hidden and a thin `interrupted` marker takes its place.
- **Cut here** drops a row and everything after it (`revert/stage` + `commit`,
  `files:false`), leaving the working tree alone.
- **Edit anything** — your message, the agent's reply, its reasoning, a tool or MCP
  result. v2 has no route that edits history in place, so lucid exports the transcript,
  changes one row, imports it as a fresh session, and drops the old one. Files are never
  touched by an edit.
- **Raw transcript** — `user`, `assistant`, `synthetic`, `model-switched`, `idle` rows;
  tool blocks show full input and full output; errors in red.
- **hide step-limit noise** (on by default) removes only the model's own remarks about
  the injected step cap, from reasoning and replies alike; untick for the raw text.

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
chosen workspace, with its own generated password and its own step agent, so nothing is
written to your `opencode.json`. Pick the model in the header — the list shows which
provider each entry bills to.

The workspace can be given as either path (`C:\projects\x` or `/mnt/c/projects/x`); lucid
normalises it. Windows paths go through 9p, which is slower per file operation than a
distro-local path.

## How a round is built

`OPENCODE_CONFIG_CONTENT` defines one extra primary agent:

```json
{"agent":{"lucid-step":{"mode":"primary","steps":2,"system":"…stepped mode…"}}}
```

`steps: 2` is what makes a round: v2 counts model calls, so call 1 = thinking + tool
calls, call 2 = the report with tools disabled. If no tools are needed the round is a
single call. v2 always needs a new input to run the next round, which is why `next round`
sends a synthetic one.

## Layout

```
src/main.mjs    boot, prefs (data/state.json), listener
src/runner.mjs  WSL spawn/kill, password, step agent config
src/v2.mjs      opencode v2 client (Basic auth, SSE)
src/rewrite.mjs pure transcript transforms: edit a row, regenerate ids
src/server.mjs  lucid's HTTP surface, SSE fan-in, auto-round decision
ui/             single page, no build step
test/           node --test
```

Tests: `npm test` (7 cases: path mapping, quote safety, every edit kind, id regeneration,
busy derivation).

## Known limits

- v2 only. A `/global/health` server (v1) is not supported.
- The permission strip is wired (`/api/permission/request` + `reply {decision}`) but has
  not been exercised against a request, because the default v2 config auto-allows the
  tools used here.
- An edit always creates a new session id; the old session is deleted, so its transcript
  goes away with it.
- Editing reasoning changes the archive; whether a provider is re-sent edited reasoning
  was not verified.
