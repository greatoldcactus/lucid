// Minimal client for the opencode v2 HTTP surface. Nothing but fetch.

export class OpenCode {
  constructor(server, log = () => {}) {
    this.server = server;
    this.log = log;
  }

  headers(extra = {}) {
    return { authorization: this.server.authHeader, ...extra };
  }

  async call(method, path, body, { timeout = 60000 } = {}) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeout);
    try {
      const res = await fetch(`${this.server.url}${path}`, {
        method,
        headers: this.headers(body ? { "content-type": "application/json" } : {}),
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: ctl.signal,
      });
      const text = await res.text();
      let data = null;
      if (text) {
        try {
          data = JSON.parse(text);
        } catch {
          data = { raw: text };
        }
      }
      if (!res.ok) {
        const detail = data?.message || data?._tag || text.slice(0, 300) || res.statusText;
        const err = new Error(`${method} ${path} -> ${res.status}: ${detail}`);
        err.status = res.status;
        err.body = data;
        throw err;
      }
      return data;
    } finally {
      clearTimeout(timer);
    }
  }

  location(ws) {
    return `location[directory]=${encodeURIComponent(ws)}`;
  }

  info() {
    return this.call("GET", "/api/info", undefined, { timeout: 5000 });
  }

  agents() {
    return this.call("GET", `/api/agent?${this.location(this.server.workspace)}`).then((r) => r?.data ?? []);
  }

  models() {
    return this.call("GET", `/api/model?${this.location(this.server.workspace)}`).then((r) => r?.data ?? []);
  }

  defaultModel() {
    return this.call("GET", `/api/model/default?${this.location(this.server.workspace)}`).then((r) => r?.data ?? null);
  }

  sessions(limit = 40) {
    return this.call("GET", `/api/session?limit=${limit}`).then((r) => r?.data ?? []);
  }

  async session(id) {
    const r = await this.call("GET", `/api/session/${id}`);
    return r?.data ?? null;
  }

  createSession({ title, agent, directory }) {
    return this.call("POST", "/api/session", {
      title: title || null,
      agent: agent || null,
      location: { directory },
    }).then((r) => r?.data ?? null);
  }

  updateSession(id, patch) {
    return this.call("PATCH", `/api/session/${id}`, patch);
  }

  deleteSession(id) {
    return this.call("DELETE", `/api/session/${id}`);
  }

  setModel(id, model) {
    return this.call("POST", `/api/session/${id}/model`, {
      model: { id: model.id, providerID: model.providerID, variant: model.variant || "default" },
    });
  }

  setAgent(id, agent) {
    return this.call("POST", `/api/session/${id}/agent`, { agent });
  }

  messages(id, { limit = 200, order = "asc" } = {}) {
    return this.call("GET", `/api/session/${id}/message?limit=${limit}&order=${order}`).then((r) => r?.data ?? []);
  }

  prompt(id, text) {
    return this.call("POST", `/api/session/${id}/prompt`, { text });
  }

  synthetic(id, text, description) {
    return this.call("POST", `/api/session/${id}/synthetic`, { text, description, resume: true });
  }

  // Transient text from the session context; does not touch history.
  async generate(id, prompt) {
    const r = await this.call("POST", `/api/session/${id}/generate`, { prompt });
    return r?.data?.text ?? "";
  }

  interrupt(id) {
    return this.call("POST", `/api/session/${id}/interrupt`);
  }

  stageRevert(id, messageID, files = false) {
    return this.call("POST", `/api/session/${id}/revert/stage`, { messageID, files });
  }

  commitRevert(id) {
    return this.call("POST", `/api/session/${id}/revert/commit`, {});
  }

  clearRevert(id) {
    return this.call("DELETE", `/api/session/${id}/revert`);
  }

  fork(id, before) {
    return this.call("POST", `/api/session/${id}/fork`, { before: before || null }).then((r) => r?.data ?? null);
  }

  exportSession(id) {
    return this.call("GET", `/api/experimental/session/${id}/export`).then((r) => r?.data ?? null);
  }

  importSession(body) {
    return this.call("POST", `/api/experimental/session/import`, body).then((r) => r?.data ?? null);
  }

  permissions() {
    return this.call("GET", `/api/permission/request?${this.location(this.server.workspace)}`).then((r) => r?.data ?? []);
  }

  replyPermission(sessionID, requestID, decision) {
    return this.call("POST", `/api/session/${sessionID}/permission/${requestID}/reply`, { decision });
  }

  // Server-sent events, one JSON object per frame.
  async *events(signal) {
    const res = await fetch(`${this.server.url}/api/event`, {
      headers: this.headers({ accept: "text/event-stream" }),
      signal,
    });
    if (!res.ok || !res.body) throw new Error(`event stream -> ${res.status}`);
    const decoder = new TextDecoder();
    let buffer = "";
    for await (const chunk of res.body) {
      buffer += decoder.decode(chunk, { stream: true });
      let cut;
      while ((cut = buffer.indexOf("\n\n")) >= 0) {
        const frame = buffer.slice(0, cut);
        buffer = buffer.slice(cut + 2);
        for (const line of frame.split("\n")) {
          if (!line.startsWith("data:")) continue;
          const raw = line.slice(5).trim();
          if (!raw) continue;
          try {
            yield JSON.parse(raw);
          } catch {}
        }
      }
    }
  }
}
