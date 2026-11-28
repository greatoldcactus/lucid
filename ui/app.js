// lucid ui: one transcript, one composer, one brake.

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
};

const S = {
  state: null,
  rows: [],
  busy: false,
  editing: null,
  atBottom: true,
  rowsTimer: null,
  stateTimer: null,
};

// ---- formatting ---------------------------------------------------------

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function md(text) {
  const parts = String(text).split(/```/);
  return parts
    .map((part, i) => {
      if (i % 2 === 1) {
        const body = part.replace(/^[a-zA-Z0-9]*\n/, "");
        return `<pre><code>${esc(body)}</code></pre>`;
      }
      return esc(part)
        .replace(/`([^`\n]+)`/g, "<code>$1</code>")
        .replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
    })
    .join("");
}

function shortJson(value, max = 400) {
  let text;
  try {
    text = typeof value === "string" ? value : JSON.stringify(value, null, 1);
  } catch {
    text = String(value);
  }
  if (text === undefined) text = "";
  return text.length > max ? text.slice(0, max) + " …" : text;
}

function toolOutput(item) {
  const state = item.state || {};
  if (state.error) return `error: ${state.error.message || JSON.stringify(state.error)}`;
  const content = state.content || [];
  if (Array.isArray(content)) {
    return content
      .map((c) => (typeof c === "string" ? c : c?.text ?? JSON.stringify(c)))
      .join("\n");
  }
  return shortJson(content);
}

function toast(message) {
  const node = $("toast");
  node.textContent = message;
  node.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (node.hidden = true), 6000);
}

// ---- api ----------------------------------------------------------------

async function api(path, body) {
  const res = await fetch(path, {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `${res.status}`);
  return data;
}

async function loadState() {
  const state = await api("/api/state");
  S.state = state;
  S.rows = state.rows || [];
  S.busy = Boolean(state.busy);
  render();
}

async function loadRows() {
  if (!S.state?.current) return;
  let data;
  try {
    data = await api(`/api/rows?session=${encodeURIComponent(S.state.current)}`);
  } catch {
    // This session is gone (an edit deletes the one it branched from): reload the state,
    // which picks a live session instead of polling a dead id forever.
    scheduleState(0);
    return;
  }
  S.rows = data.rows || [];
  S.busy = Boolean(data.busy);
  renderTranscript();
  renderChrome();
}

function scheduleRows(delay = 180) {
  clearTimeout(S.rowsTimer);
  S.rowsTimer = setTimeout(() => loadRows().catch(() => {}), delay);
}

function scheduleState(delay = 500) {
  clearTimeout(S.stateTimer);
  S.stateTimer = setTimeout(() => loadState().catch(() => {}), delay);
}

// ---- rendering ----------------------------------------------------------

function renderChrome() {
  const st = S.state;
  if (!st) return;
  $("workspace").textContent = st.workspaceWin || st.workspace;
  $("workspace").title = st.workspace;
  $("version").textContent = st.version ? `opencode ${st.version} · ${st.distro}` : "";
  const dot = $("status");
  dot.className = `dot ${S.busy ? "busy" : "idle"}`;
  dot.title = S.busy ? "running" : "idle";

  const sessions = $("sessions");
  const wanted = st.sessions
    .map((s) => `${s.id}|${s.title}`)
    .join("|");
  if (sessions.dataset.signature !== wanted) {
    sessions.dataset.signature = wanted;
    sessions.innerHTML = "";
    for (const s of st.sessions) {
      const opt = el("option", null, s.title);
      opt.value = s.id;
      sessions.append(opt);
    }
  }
  if (st.current) sessions.value = st.current;

  const models = $("models");
  const sig = `${st.models.map((m) => `${m.providerID}/${m.id}`).join("|")}#${st.model?.id || ""}`;
  if (models.dataset.signature !== sig) {
    models.dataset.signature = sig;
    models.innerHTML = "";
    const sorted = [...st.models].sort(
      (a, b) => (a.name || a.id).localeCompare(b.name || b.id) || a.providerID.localeCompare(b.providerID),
    );
    for (const m of sorted) {
      const opt = el("option", null, `${m.name || m.id} · ${m.providerID}`);
      opt.value = `${m.providerID}/${m.id}`;
      models.append(opt);
    }
  }
  if (st.model) models.value = `${st.model.providerID}/${st.model.id}`;

  $("stop").checked = st.stopAfterRound;
  $("abort").hidden = !S.busy;
  $("send").hidden = S.busy;
  // Only a cut round can be released: an empty input resumes it. A round the model ended
  // by itself has nothing to resume, and the button would have to put words in its mouth.
  $("next").hidden = S.busy || !S.state?.current || !st.resume;
  $("next").textContent = "▶ resume";
  renderPermissions();
}

function renderPermissions() {
  const box = $("permissions");
  const pending = S.state?.pending || [];
  box.innerHTML = "";
  box.hidden = pending.length === 0;
  for (const p of pending) {
    const card = el("div", "permission");
    card.append(el("div", null, `${p.action || "permission"} requested`));
    const what = (p.resources || []).join(", ") || p.message || "";
    if (what) card.append(el("div", "cmd", what));
    const bar = el("div", "bar");
    for (const [label, decision] of [
      ["allow once", "once"],
      ["always", "always"],
      ["reject", "reject"],
    ]) {
      const b = el("button", decision === "reject" ? "danger" : "", label);
      b.onclick = () =>
        api("/api/permission", { requestID: p.id, sessionID: p.sessionID, decision })
          .then(() => loadState())
          .catch((err) => toast(err.message));
      bar.append(b);
    }
    card.append(bar);
    box.append(card);
  }
}

function actionsFor(row, extra) {
  const wrap = el("span", "actions");
  for (const item of extra) {
    const b = el("button", null, item.label);
    b.title = item.title || item.label;
    b.onclick = item.run;
    wrap.append(b);
  }
  const cut = el("button", null, "✂ cut");
  cut.title = "drop this row and everything after it (files untouched)";
  cut.onclick = () => {
    if (!confirm("Cut history at this row? Everything after it disappears. Files are not touched.")) return;
    api("/api/cut", { messageID: row.id })
      .then((state) => {
        S.state = state;
        S.rows = state.rows || [];
        render();
      })
      .catch((err) => toast(err.message));
  };
  wrap.append(cut);
  return wrap;
}

function editorFor(initial, onSave) {
  const box = el("div", "editor");
  const area = el("textarea");
  area.value = S.editing?.draft ?? initial;
  // The transcript is rebuilt on every event and every 15s poll. Whatever has been typed
  // belongs to S.editing, not to the row, or a poll would throw it away mid-sentence.
  area.oninput = () => {
    if (!S.editing) return;
    S.editing.draft = area.value;
    S.editing.caret = area.selectionStart;
  };
  const bar = el("div", "bar");
  const save = el("button", null, "save (rewrites history)");
  save.onclick = () => onSave(area.value);
  const cancel = el("button", "ghost", "cancel");
  cancel.onclick = () => {
    S.editing = null;
    render();
  };
  bar.append(save, cancel);
  box.append(area, bar);
  queueMicrotask(() => {
    area.focus();
    area.setSelectionRange(area.value.length, area.value.length);
  });
  return box;
}

function saveEdit(row, kind, index, value) {
  S.editing = null;
  api("/api/edit", { messageID: row.id, kind, index, value })
    .then((state) => {
      S.state = state;
      S.rows = state.rows || [];
      render();
      toast("edited: new session branch created");
    })
    .catch((err) => toast(err.message));
}

function toolDetails(item) {
  const state = item.state || {};
  const failed = state.status === "error" || Boolean(state.error);
  const box = el("details", `tool${failed ? " error" : ""}`);
  box.open = true;
  const summary = el("summary");
  summary.append(el("span", "name", item.name || "tool"));
  summary.append(el("span", "state", ` · ${state.status || "called"}`));
  if (state.metadata?.truncated) summary.append(el("span", "state", " · truncated"));
  box.append(summary);
  box.append(el("pre", null, shortJson(state.input, 4000)));
  const out = toolOutput(item);
  if (out) box.append(el("pre", null, out));
  return box;
}

function rowNode(row) {
  const type = row.type;

  if (type === "user") {
    const wrap = el("div", "row user");
    const meta = el("div", "meta");
    meta.append(el("span", null, "you"));
    meta.append(actionsFor(row, []));
    wrap.append(meta);
    if (S.editing?.id === row.id) {
      wrap.append(
        editorFor(row.text || "", (value) => saveEdit(row, "text", 0, value)),
      );
    } else {
      wrap.append(el("div", "bubble", row.text || ""));
      const edit = el("button", null, "✎ edit");
      edit.onclick = () => {
        S.editing = { id: row.id, kind: "text" };
        render();
      };
      meta.querySelector(".actions").prepend(edit);
    }
    return wrap;
  }

  if (type === "assistant") {
    // A held round: lucid stopped this call the moment it started. Its tool predecessors
    // are complete; what is left here is the first tokens of the next thought.
    if (row.error?.type === "aborted") {
      const partial = (row.content || []).map((item) => item.text || "").join("").trim();
      const thin = el("div", "thin interrupted");
      thin.append(el("span", "tag", "cut"));
      thin.append(
        el("span", null, partial ? `held after one call · ${partial.length} chars of the next thought` : "held after one call"),
      );
      if (partial) {
        const fold = el("details", "reasoning");
        fold.append(el("summary", null, "first tokens"));
        fold.append(el("pre", "reasoning-text", partial));
        thin.append(fold);
      }
      return thin;
    }
    const wrap = el("div", "row assistant");
    const meta = el("div", "meta");
    meta.append(el("span", null, row.agent || "assistant"));
    if (row.finish) meta.append(el("span", null, `· ${row.finish}`));
    if (row.tokens) meta.append(el("span", null, `· ${row.tokens.input || 0} in / ${row.tokens.output || 0} out`));
    if (row.cost) meta.append(el("span", null, `· $${Number(row.cost).toFixed(4)}`));
    meta.append(actionsFor(row, []));
    wrap.append(meta);

    const content = row.content || [];
    let textIndex = 0;
    let reasoningIndex = 0;
    let toolIndex = 0;
    for (const item of content) {
      if (item.type === "reasoning") {
        const index = reasoningIndex++;
        const box = el("details", "reasoning");
        box.open = true;
        const summary = el("summary");
        summary.append(el("span", null, "thinking"));
        if (S.editing?.id === row.id && S.editing.kind === "reasoning" && S.editing.index === index) {
          box.append(editorFor(item.text || "", (value) => saveEdit(row, "reasoning", index, value)));
        } else {
          summary.onclick = (event) => {
            if (!event.altKey) return;
            event.preventDefault();
            S.editing = { id: row.id, kind: "reasoning", index };
            render();
          };
          summary.title = "alt+click to edit";
          box.append(summary, el("pre", "reasoning-text", item.text || ""));
        }
        wrap.append(box);
        continue;
      }
      if (item.type === "text") {
        const index = textIndex++;
        if (S.editing?.id === row.id && S.editing.kind === "assistantText" && S.editing.index === index) {
          wrap.append(editorFor(item.text || "", (value) => saveEdit(row, "assistantText", index, value)));
        } else {
          const block = el("div", "text item");
          block.innerHTML = md(item.text || "");
          const edit = el("button", "ghost", "✎");
          edit.title = "edit this text (rewrites history)";
          edit.onclick = () => {
            S.editing = { id: row.id, kind: "assistantText", index };
            render();
          };
          block.append(edit);
          wrap.append(block);
        }
        continue;
      }
      if (item.type === "tool") {
        const index = toolIndex++;
        const block = el("div", "item");
        if (S.editing?.id === row.id && S.editing.kind === "tool" && S.editing.index === index) {
          block.append(editorFor(toolOutput(item), (value) => saveEdit(row, "tool", index, value)));
        } else {
          const details = toolDetails(item);
          const edit = el("button", "ghost", "✎ output");
          edit.title = "rewrite this tool result (new session branch)";
          edit.onclick = () => {
            S.editing = { id: row.id, kind: "tool", index };
            render();
          };
          details.querySelector("summary").append(edit);
          block.append(details);
        }
        wrap.append(block);
        continue;
      }
      if (item.type === "error") {
        wrap.append(el("div", "thin error", `${item.error?.type || "error"}: ${item.error?.message || ""}`));
      }
    }
    if (row.error) {
      wrap.append(el("div", "thin error", `${row.error.type || "error"}: ${row.error.message || ""}`));
    }
    return wrap;
  }

  if (type === "synthetic") {
    const thin = el("div", "thin");
    thin.append(el("span", "tag", row.description || "round"));
    thin.append(el("span", null, row.text || ""));
    return thin;
  }

  if (type === "idle") {
    const outcome = row.outcome || "idle";
    const thin = el("div", `thin${outcome === "interrupted" ? " interrupted" : outcome === "failed" ? " error" : ""}`);
    thin.append(el("span", "tag", "idle"));
    thin.append(el("span", null, outcome));
    if (row.error?.message) thin.append(el("span", null, row.error.message));
    return thin;
  }

  if (type === "model-switched") {
    const thin = el("div", "thin");
    thin.append(el("span", "tag", "model"));
    thin.append(el("span", null, row.model ? `${row.model.providerID}/${row.model.id}` : "switched"));
    return thin;
  }

  if (type === "agent-switched") {
    const thin = el("div", "thin");
    thin.append(el("span", "tag", "agent"));
    thin.append(el("span", null, row.agent || "switched"));
    return thin;
  }

  const thin = el("div", "thin");
  thin.append(el("span", "tag", type || "row"));
  thin.append(el("span", null, shortJson(Object.fromEntries(Object.entries(row).filter(([k]) => !["id", "time", "type"].includes(k))), 240)));
  return thin;
}

function renderTranscript() {
  // An open editor owns its DOM: rebuilding would drop the draft and the caret. Rows keep
  // arriving in S.rows, so one render after save or cancel catches up.
  if (S.editing && $("transcript").querySelector(".editor")) return;
  const main = $("transcript");
  const nearBottom = main.scrollHeight - main.scrollTop - main.clientHeight < 120;
  main.innerHTML = "";
  let lastAssistant = null;
  for (const row of S.rows) {
    if (row.type === "assistant") lastAssistant = row;
    main.append(rowNode(row));
  }
  if (!S.busy && S.state?.resume) {
    const thin = el("div", "thin interrupted");
    thin.append(el("span", "tag", "held"));
    thin.append(el("span", null, "one call done · resume to release the next"));
    main.append(thin);
  }
  if (S.busy) {
    const typing = el("div", "thin");
    typing.append(el("span", "tag", "…"));
    typing.append(el("span", null, "running"));
    main.append(typing);
  }
  if (nearBottom) main.scrollTop = main.scrollHeight;
  window.__lastAssistant = lastAssistant;
}

function render() {
  renderChrome();
  renderTranscript();
}

// ---- events -------------------------------------------------------------

function connect() {
  const source = new EventSource("/api/events");
  source.onmessage = (event) => {
    let ev;
    try {
      ev = JSON.parse(event.data);
    } catch {
      return;
    }
    const sid = ev?.data?.sessionID;
    if (ev.type === "lucid.hello") return;
    if (sid && S.state?.current && sid === S.state.current) scheduleRows(120);
    if (/session\.(created|deleted|renamed|archived|unarchived|forked|moved)/.test(ev.type || "")) scheduleState(400);
    if (/session\.permissions/.test(ev.type || "")) scheduleState(200);
    if (/execution\.(started|succeeded|failed|interrupted)|session\.idle/.test(ev.type || "")) scheduleRows(80);
  };
  source.onerror = () => {
    source.close();
    setTimeout(connect, 1500);
  };
}

// ---- actions ------------------------------------------------------------

function send() {
  const box = $("input");
  const text = box.value.trim();
  if (!text) return;
  box.value = "";
  box.style.height = "auto";
  api("/api/prompt", { text })
    .then((state) => {
      S.state = state;
      S.rows = state.rows || [];
      render();
    })
    .catch((err) => {
      box.value = text;
      toast(err.message);
    });
}

function wire() {
  $("send").onclick = send;
  $("abort").onclick = () => api("/api/stop", {}).then(() => scheduleRows(150)).catch((e) => toast(e.message));
  $("next").onclick = () =>
    api("/api/next", {})
      .then((r) => {
        if (r && r.released === false) toast(r.reason || "nothing to resume");
        scheduleRows(150);
      })
      .catch((e) => toast(e.message));

  $("input").addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      send();
    }
  });
  $("input").addEventListener("input", (event) => {
    const box = event.target;
    box.style.height = "auto";
    box.style.height = `${Math.min(box.scrollHeight, 220)}px`;
  });

  $("stop").onchange = (event) =>
    api("/api/prefs", { stopAfterRound: event.target.checked })
      .then((state) => {
        S.state = state;
        renderChrome();
      })
      .catch((err) => toast(err.message));

  $("new").onclick = () =>
    api("/api/sessions", {})
      .then((state) => {
        S.state = state;
        S.rows = state.rows || [];
        render();
        $("input").focus();
      })
      .catch((err) => toast(err.message));

  $("sessions").onchange = (event) =>
    api("/api/select", { id: event.target.value })
      .then((state) => {
        S.state = state;
        S.rows = state.rows || [];
        render();
      })
      .catch((err) => toast(err.message));

  $("models").onchange = (event) => {
    const [providerID, ...rest] = event.target.value.split("/");
    const id = rest.join("/");
    api("/api/prefs", { model: { id, providerID } })
      .then((state) => {
        S.state = state;
        renderChrome();
        toast(`model: ${id}`);
      })
      .catch((err) => toast(err.message));
  };

  $("workspace").onclick = () => {
    const next = prompt("workspace folder (Windows or WSL path)", S.state?.workspaceWin || S.state?.workspace || "");
    if (!next) return;
    api("/api/workspace", { path: next })
      .then((state) => {
        S.state = state;
        S.rows = state.rows || [];
        render();
      })
      .catch((err) => toast(err.message));
  };
}

wire();
loadState().catch((err) => toast(err.message));
connect();
setInterval(() => {
  if (!document.hidden) scheduleRows(0);
}, 15000);
