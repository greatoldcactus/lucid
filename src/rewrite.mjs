// Pure transcript transforms: lucid never edits history in place (the API has no
// route for it), so an edit is "export, change one row, import as a new session".

import { randomBytes } from "node:crypto";

const rid = (prefix) => `${prefix}_lucid${randomBytes(9).toString("hex")}`;

export function regenerateIds(transcript) {
  const copy = structuredClone(transcript);
  copy.info.id = rid("ses");
  copy.info.outcome = "succeeded";
  const used = new Set();
  copy.messages = (copy.messages || []).map((m) => {
    let id = rid("msg");
    while (used.has(id)) id = rid("msg");
    used.add(id);
    return { ...m, id };
  });
  return copy;
}

// kind: "text" (user message text), "assistantText", "reasoning", "tool"
export function editRow(transcript, { messageID, kind, index = 0, value }) {
  const copy = structuredClone(transcript);
  const message = copy.messages.find((m) => m.id === messageID);
  if (!message) throw new Error(`no message ${messageID}`);
  if (kind === "text") {
    if (message.type !== "user" && message.type !== "synthetic") throw new Error(`row ${message.type} has no plain text`);
    message.text = value;
    const payload = message.payload ? { ...message.payload, text: value } : null;
    if (payload) message.payload = payload;
    return copy;
  }
  const content = message.content || [];
  if (kind === "assistantText" || kind === "reasoning") {
    const wanted = kind === "reasoning" ? "reasoning" : "text";
    const items = content.filter((c) => c.type === wanted);
    const target = items[index];
    if (!target) throw new Error(`no ${wanted} item #${index}`);
    target.text = value;
    return copy;
  }
  if (kind === "tool") {
    const items = content.filter((c) => c.type === "tool");
    const target = items[index];
    if (!target) throw new Error(`no tool item #${index}`);
    target.state = { ...(target.state || {}), status: "completed", content: [{ type: "text", text: value }] };
    delete target.state.error;
    return copy;
  }
  throw new Error(`unknown edit kind ${kind}`);
}

// A held round ends by interrupt, and its half-written row is reverted away, so a
// transcript may legitimately end on an assistant row. Queued work is a trailing user or
// synthetic input; anything else means nothing is running.
export function isBusy(rows) {
  const last = rows[rows.length - 1];
  return Boolean(last) && (last.type === "user" || last.type === "synthetic");
}
