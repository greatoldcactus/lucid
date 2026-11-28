// lucid's own HTTP surface: state, actions, and one SSE stream to the browser.

import http from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Server, STEP_AGENT, killPort } from "./runner.mjs";
import { OpenCode } from "./v2.mjs";
import { editRow, regenerateIds, isBusy } from "./rewrite.mjs";
import { shouldHold, releaseInput } from "./rounds.mjs";
import { toWslPath, toWindowsPath, pickDistro } from "./paths.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const UI = path.join(here, "..", "ui");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MAX_AUTO_ROUNDS = 12;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

export class Lucid {
  constructor({ prefs, savePrefs, log = () => {} }) {
    this.prefs = prefs;
    this.savePrefs = savePrefs;
    this.log = log;
    this.clients = new Set();
    this.current = null;
    this.busy = new Map();
    this.rounds = new Map();
    this.steps = new Map();
    this.holding = new Map();
    this.resume = new Set();
    this.gone = new Set();
    this.autoPending = new Set();
    this.version = null;
    this.starting = null;
  }

  async boot() {
    this.prefs.distro = this.prefs.distro || pickDistro();
    this.prefs.workspace = toWslPath(this.prefs.workspace || process.env.LUCID_WORKSPACE || "C:\\projects");
    // A killed lucid leaves its WSL server running; clear the port we used last time.
    if (this.prefs.lastPort) killPort(this.prefs.distro, this.prefs.lastPort);
    await this.restartServer();
    if (!this.prefs.model) {
      const def = await this.oc.defaultModel().catch(() => null);
      if (def) this.prefs.model = { id: def.id, providerID: def.providerID, name: def.name };
    }
    this.pump().catch((err) => this.log(`event pump stopped: ${err.message}`));
  }

  async restartServer() {
    if (this.starting) return this.starting;
    this.starting = (async () => {
      if (this.server) await this.server.stop();
      this.server = new Server({ distro: this.prefs.distro, workspace: this.prefs.workspace, log: this.log });
      const info = await this.server.start();
      this.version = info.version;
      this.prefs.lastPort = this.server.port;
      this.savePrefs().catch(() => {});
      this.oc = new OpenCode(this.server, this.log);
      this.current = null;
      this.rounds.clear();
      this.gone.clear();
    })();
    try {
      return await this.starting;
    } finally {
      this.starting = null;
    }
  }

  async shutdown() {
    if (this.server) await this.server.stop();
  }

  // ---- events -------------------------------------------------------------

  async pump() {
    while (true) {
      const ctl = new AbortController();
      try {
        for await (const ev of this.oc.events(ctl.signal)) this.onEvent(ev);
      } catch (err) {
        this.log(`event stream: ${err.message}`);
      }
      await sleep(1200);
      if (this.server && !(await this.server.health())) {
        this.log("server went away, restarting");
        try {
          await this.restartServer();
        } catch (err) {
          this.log(`restart failed: ${err.message}`);
        }
      }
    }
  }

  onEvent(ev) {
    const data = ev?.data || {};
    const sid = data.sessionID;
    switch (ev?.type) {
      case "session.execution.started":
        if (sid) {
          this.busy.set(sid, true);
          this.steps.set(sid, 0);
          this.holding.delete(sid);
        }
        break;
      // The step's tools have already run when it ends with "tool-calls", so what comes
      // next is the following thought: send the interrupt out before it is scheduled.
      case "session.step.ended":
        if (sid && data.finish === "tool-calls") this.hold(sid, null);
        break;
      // The aborted call names itself here, which is the row to revert if it got as far
      // as writing anything.
      case "session.step.failed":
        if (sid && this.holding.has(sid) && !this.holding.get(sid) && data.assistantMessageID) {
          this.holding.set(sid, data.assistantMessageID);
        }
        break;
      // Backstop: an interrupt that arrives late still meets the call it meant to cut.
      case "session.step.started": {
        if (!sid) break;
        const step = (this.steps.get(sid) || 0) + 1;
        this.steps.set(sid, step);
        if (shouldHold(step)) this.hold(sid, data.assistantMessageID);
        break;
      }
      case "session.execution.succeeded":
        // The model stopped by itself: the round is over and nothing can be released, so
        // auto mode ends here too.
        if (sid) {
          this.busy.set(sid, false);
          this.resume.delete(sid);
          this.holding.delete(sid);
        }
        break;
      case "session.execution.interrupted":
        if (!sid) break;
        this.resume.add(sid);
        // Our own cut reads as the end of the round. The session stays busy until the row
        // it left is gone, so a fast click cannot race the revert below.
        if (this.holding.has(sid)) {
          const heldID = this.holding.get(sid);
          this.holding.delete(sid);
          this.finishHold(sid, heldID);
        } else {
          this.busy.set(sid, false);
        }
        break;
      case "session.execution.failed":
        if (sid) {
          this.busy.set(sid, false);
          this.resume.delete(sid);
        }
        break;
      default:
        break;
    }
    this.broadcast({ type: ev?.type, data, location: ev?.location });
  }

  // Interrupt the call that just started. Its tool predecessors are already settled, so
  // nothing is lost; the assistant row it leaves behind holds the first tokens of the
  // next thought, which the user can release again.
  hold(sid, messageID) {
    if (this.holding.has(sid)) return;
    this.holding.set(sid, messageID || null);
    this.oc
      .interrupt(sid)
      .then((res) => {
        // A very fast second call can finish before the interrupt arrives; the round is
        // then simply a whole turn and nothing was held.
        if (res && res.interrupted === false) {
          this.holding.delete(sid);
          this.log(`hold missed on ${sid}: the round had already finished`);
          return;
        }
        this.log(`round held on ${sid}${messageID ? ` (${messageID})` : ""}`);
      })
      .catch((err) => {
        this.holding.delete(sid);
        this.log(`hold failed: ${err.message}`);
      });
  }

  // The cut call leaves an assistant row holding the first tokens of the next thought.
  // That row is history, so on the next release the model reads its own fragment as
  // content — measured: it concluded the user's message had been "cut off". Reverting the
  // row leaves only the finished thought and its tool results; the interrupted execution
  // survives that, so the next release still resumes exactly where work stopped.
  async finishHold(sid, messageID) {
    if (messageID) {
      try {
        await this.oc.stageRevert(sid, messageID, false);
        await this.oc.commitRevert(sid);
        this.log(`held row dropped (${messageID})`);
      } catch (err) {
        this.log(`could not drop the held row: ${err.message}`);
      }
    }
    this.busy.set(sid, false);
    await this.maybeAutoContinue(sid);
  }

  // The one place that decides what an input that continues a task looks like. Returns
  // false when there is nothing to resume, which is the honest answer for a round the
  // model ended itself: no words are put in its mouth.
  async release(sid) {
    const input = releaseInput({ interrupted: this.resume.has(sid) });
    if (!input) return false;
    if (this.busy.get(sid)) throw new Error("a round is still settling");
    await this.oc.synthetic(sid, input.text, input.description);
    return true;
  }

  broadcast(payload) {
    const frame = `data: ${JSON.stringify(payload)}\n\n`;
    for (const res of this.clients) {
      try {
        res.write(frame);
      } catch {}
    }
  }

  // Auto mode: only when the user unticked "stop after each round", and only while
  // the step agent marks its report with MORE.
  async maybeAutoContinue(sid) {
    if (!sid || sid !== this.current) return;
    if (this.prefs.stopAfterRound !== false) return;
    if (this.autoPending.has(sid)) return;
    const rounds = this.rounds.get(sid) || 0;
    if (rounds >= MAX_AUTO_ROUNDS) {
      this.log(`auto: ${MAX_AUTO_ROUNDS} rounds, waiting for the user`);
      return;
    }
    this.autoPending.add(sid);
    try {
      await sleep(400);
      // A transient read of the session, no history mutation: is there work left?
      const answer = await this.oc.generate(
        sid,
        "Answer with one word and nothing else: MORE if the task still has work you can " +
          "do without the user, or STOP if you are waiting on the user or the task is finished.",
      );
      const word = /\b(MORE|STOP)\b/i.exec(answer)?.[1]?.toUpperCase() || "STOP";
      if (word !== "MORE") return;
      this.rounds.set(sid, rounds + 1);
      await this.release(sid);
    } catch (err) {
      this.log(`auto continue failed: ${err.message}`);
    } finally {
      this.autoPending.delete(sid);
    }
  }

  // ---- helpers ------------------------------------------------------------

  async rows(sid = this.current) {
    if (!sid) return [];
    try {
      return await this.oc.messages(sid);
    } catch (err) {
      // A session id can outlive the session itself: an edit deletes the session it
      // branched from, and a restarted opencode loses everything it had. Forget the id
      // the first time it answers 404 instead of asking for it on every poll.
      if (err.status === 404) this.forget(sid);
      else this.log(`rows: ${err.message}`);
      return [];
    }
  }

  forget(sid) {
    if (this.gone.has(sid)) return;
    this.gone.add(sid);
    this.log(`session ${sid} is gone; forgetting it`);
    if (this.current === sid) this.current = null;
    this.resume.delete(sid);
    this.steps.delete(sid);
    this.busy.delete(sid);
    this.holding.delete(sid);
    this.rounds.delete(sid);
  }

  async pending() {
    try {
      const all = await this.oc.permissions();
      return all.filter((p) => !this.current || p.sessionID === this.current);
    } catch {
      return [];
    }
  }

  async state() {
    const sessions = await this.oc.sessions().catch(() => []);
    const mine = sessions
      .filter((s) => !s.location?.directory || s.location.directory === this.prefs.workspace)
      .filter((s) => !this.gone.has(s.id))
      .map((s) => ({
        id: s.id,
        title: s.title || "untitled",
        updated: s.time?.updated || s.time?.created || 0,
        outcome: s.outcome || null,
        cost: s.cost || 0,
      }))
      .sort((a, b) => b.updated - a.updated);
    if (!this.current || !mine.some((s) => s.id === this.current)) {
      this.current = mine[0]?.id || null;
    }
    const rows = await this.rows();
    const [agents, models] = await Promise.all([
      this.oc.agents().catch(() => []),
      this.oc.models().catch(() => []),
    ]);
    return {
      version: this.version,
      distro: this.prefs.distro,
      workspace: this.prefs.workspace,
      workspaceWin: toWindowsPath(this.prefs.workspace),
      model: this.prefs.model || null,
      stopAfterRound: this.prefs.stopAfterRound !== false,
      resume: Boolean(this.current && this.resume.has(this.current)),
      sessions: mine,
      current: this.current,
      rows,
      busy: this.busy.get(this.current) ?? isBusy(rows),
      pending: await this.pending(),
      agents: agents.map((a) => ({ id: a.id, name: a.name })),
      stepAgent: agents.some((a) => a.id === STEP_AGENT),
      models: models.map((m) => ({ id: m.modelID || m.id, providerID: m.providerID, name: m.name })),
    };
  }

  // ---- actions -----------------------------------------------------------

  async createSession(title) {
    const session = await this.oc.createSession({ title, agent: STEP_AGENT, directory: this.prefs.workspace });
    if (!session?.id) throw new Error("session create returned nothing");
    if (this.prefs.model) await this.oc.setModel(session.id, this.prefs.model).catch((e) => this.log(e.message));
    this.current = session.id;
    this.rounds.set(session.id, 0);
    return session;
  }

  async prompt(text) {
    if (!this.current) await this.createSession(null);
    this.rounds.set(this.current, 0);
    this.resume.delete(this.current);
    await this.oc.prompt(this.current, text);
  }

  async next() {
    const sid = this.current;
    if (!sid) return { released: false, reason: "no session" };
    if (!this.resume.has(sid)) return { released: false, reason: "nothing to resume: the round ended by itself" };
    this.rounds.set(sid, (this.rounds.get(sid) || 0) + 1);
    return { released: await this.release(sid) };
  }

  async stop() {
    if (!this.current) return;
    await this.oc.interrupt(this.current);
  }

  async cut(messageID) {
    await this.oc.stageRevert(this.current, messageID, false);
    await this.oc.commitRevert(this.current);
  }

  // Edit = export the projection, change one row, import as a fresh session, drop the old one.
  async edit({ messageID, kind, index, value }) {
    const sid = this.current;
    const transcript = await this.oc.exportSession(sid);
    const changed = regenerateIds(editRow(transcript, { messageID, kind, index, value }));
    changed.location = { directory: this.prefs.workspace };
    const imported = await this.oc.importSession({
      info: changed.info,
      messages: changed.messages,
      location: { directory: this.prefs.workspace },
    });
    if (!imported?.id) throw new Error("import returned nothing");
    await this.oc.deleteSession(sid).catch((e) => this.log(`old session left behind: ${e.message}`));
    this.current = imported.id;
    this.rounds.set(imported.id, 0);
    return imported;
  }

  async forkSession(before) {
    const child = await this.oc.fork(this.current, before);
    if (child?.id) this.current = child.id;
    return child;
  }

  setWorkspace(input) {
    this.prefs.workspace = toWslPath(input);
    return this.savePrefs().then(() => this.restartServer());
  }

  // ---- http --------------------------------------------------------------

  async handle(req, res) {
    const url = new URL(req.url, "http://127.0.0.1");
    try {
      if (url.pathname === "/api/events") return this.sse(req, res);
      if (url.pathname.startsWith("/api/")) return await this.api(req, res, url);
      return await this.static(res, url.pathname);
    } catch (err) {
      this.send(res, 500, { error: err.message });
    }
  }

  sse(req, res) {
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });
    res.write(`data: ${JSON.stringify({ type: "lucid.hello" })}\n\n`);
    this.clients.add(res);
    const keep = setInterval(() => {
      try {
        res.write(": keep\n\n");
      } catch {}
    }, 25000);
    req.on("close", () => {
      clearInterval(keep);
      this.clients.delete(res);
    });
  }

  async api(req, res, url) {
    const method = req.method || "GET";
    const body = method === "POST" ? await readJson(req) : {};
    const route = `${method} ${url.pathname}`;
    switch (route) {
      case "GET /api/state":
        return this.send(res, 200, await this.state());
      case "GET /api/rows": {
        const sid = url.searchParams.get("session") || this.current;
        const rows = await this.rows(sid);
        // Say so instead of answering with an empty transcript: the browser holding a
        // dead id (an edit deletes the session it branched from) reloads and picks a live
        // one, rather than showing nothing until the next session event.
        if (sid && this.gone.has(sid)) return this.send(res, 404, { error: "session gone" });
        return this.send(res, 200, { rows, busy: this.busy.get(sid) ?? isBusy(rows) });
      }
      case "POST /api/workspace": {
        await this.setWorkspace(body.path);
        return this.send(res, 200, await this.state());
      }
      case "POST /api/sessions": {
        await this.createSession(body.title || null);
        return this.send(res, 200, await this.state());
      }
      case "POST /api/select": {
        this.current = body.id || null;
        return this.send(res, 200, await this.state());
      }
      case "POST /api/prompt": {
        await this.prompt(String(body.text || "").trim());
        return this.send(res, 200, await this.state());
      }
      case "POST /api/next": {
        return this.send(res, 200, await this.next());
      }
      case "POST /api/stop": {
        await this.stop();
        return this.send(res, 200, { ok: true });
      }
      case "POST /api/cut": {
        await this.cut(body.messageID);
        return this.send(res, 200, await this.state());
      }
      case "POST /api/edit": {
        await this.edit(body);
        return this.send(res, 200, await this.state());
      }
      case "POST /api/prefs": {
        if (typeof body.stopAfterRound === "boolean") this.prefs.stopAfterRound = body.stopAfterRound;
        if (body.model && body.model.id) this.prefs.model = body.model;
        await this.savePrefs();
        if (body.model && this.current) await this.oc.setModel(this.current, body.model).catch(() => {});
        return this.send(res, 200, await this.state());
      }
      case "POST /api/permission": {
        await this.oc.replyPermission(body.sessionID, body.requestID, body.decision);
        return this.send(res, 200, { ok: true });
      }
      default:
        return this.send(res, 404, { error: `no route ${route}` });
    }
  }

  async static(res, pathname) {
    const rel = pathname === "/" ? "index.html" : pathname.slice(1);
    const file = path.join(UI, rel);
    if (!file.startsWith(UI)) return this.send(res, 403, { error: "outside ui" });
    try {
      const data = await readFile(file);
      res.writeHead(200, { "content-type": MIME[path.extname(file)] || "application/octet-stream" });
      res.end(data);
    } catch {
      this.send(res, 404, { error: "not found" });
    }
  }

  send(res, status, payload) {
    const body = JSON.stringify(payload);
    res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
    res.end(body);
  }
}

async function readJson(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return {};
  }
}

export function createHandler(lucid) {
  return (req, res) => lucid.handle(req, res);
}

export function listen(lucid, port = 4281, host = "127.0.0.1") {
  return http.createServer(createHandler(lucid)).listen(port, host);
}
