import test from "node:test";
import assert from "node:assert/strict";
import { toWslPath, toWindowsPath, shQuote } from "../src/paths.mjs";
import { regenerateIds, editRow, isBusy } from "../src/rewrite.mjs";

test("windows paths become wsl paths", () => {
  assert.equal(toWslPath("C:\\projects\\lucid"), "/mnt/c/projects/lucid");
  assert.equal(toWslPath("C:/projects"), "/mnt/c/projects");
  assert.equal(toWslPath("d:\\x\\y\\"), "/mnt/d/x/y");
  assert.equal(toWslPath("/mnt/c/projects"), "/mnt/c/projects");
  assert.equal(toWslPath("/home/user/code/"), "/home/user/code");
  assert.equal(toWindowsPath("/mnt/c/projects/lucid"), "C:\\projects\\lucid");
  assert.equal(toWindowsPath("/home/user/code"), null);
});

test("a workspace with a quote is refused rather than misquoted", () => {
  assert.throws(() => shQuote("/mnt/c/it's"), /single quote/);
  assert.equal(shQuote("/mnt/c/projects"), "'/mnt/c/projects'");
});

const transcript = () => ({
  info: { id: "ses_old", projectID: "proj", agent: "lucid-step" },
  messages: [
    { id: "msg_1", type: "model-switched", model: { id: "m", providerID: "p" } },
    { id: "msg_2", type: "user", text: "read a.txt" },
    {
      id: "msg_3",
      type: "assistant",
      finish: "tool-calls",
      content: [
        { type: "tool", name: "read", state: { status: "completed", input: { path: "a.txt" }, content: [{ type: "text", text: "hello" }] } },
      ],
    },
    {
      id: "msg_4",
      type: "assistant",
      finish: "stop",
      content: [
        { type: "reasoning", text: "it says hello" },
        { type: "text", text: "a.txt says hello" },
      ],
    },
    { id: "msg_5", type: "idle", outcome: "succeeded" },
  ],
});

test("edit rewrites one user message and leaves the rest alone", () => {
  const before = transcript();
  const after = editRow(before, { messageID: "msg_2", kind: "text", value: "read b.txt" });
  assert.equal(after.messages.find((m) => m.id === "msg_2").text, "read b.txt");
  assert.equal(before.messages.find((m) => m.id === "msg_2").text, "read a.txt", "input is not mutated");
  assert.equal(after.messages.length, 5);
});

test("edit rewrites a tool result: content replaced, error cleared", () => {
  const before = transcript();
  before.messages[2].content[0].state = { status: "error", error: { type: "x", message: "boom" } };
  const after = editRow(before, { messageID: "msg_3", kind: "tool", index: 0, value: "banana" });
  const tool = after.messages[2].content[0];
  assert.equal(tool.state.status, "completed");
  assert.equal(tool.state.error, undefined);
  assert.equal(tool.state.content[0].text, "banana");
});

test("edit rewrites assistant text and reasoning by index", () => {
  const after = editRow(transcript(), { messageID: "msg_4", kind: "assistantText", index: 0, value: "a.txt says banana" });
  assert.equal(after.messages[3].content[1].text, "a.txt says banana");
  const second = editRow(transcript(), { messageID: "msg_4", kind: "reasoning", index: 0, value: "hmm" });
  assert.equal(second.messages[3].content[0].text, "hmm");
  assert.throws(() => editRow(transcript(), { messageID: "msg_4", kind: "tool", index: 0, value: "x" }), /no tool item/);
});

test("regenerated ids are fresh and unique", () => {
  const copy = regenerateIds(transcript());
  assert.match(copy.info.id, /^ses_/);
  assert.notEqual(copy.info.id, "ses_old");
  const ids = copy.messages.map((m) => m.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.every((id) => /^msg_/.test(id) && id !== "msg_1"));
  assert.equal(copy.messages[1].text, "read a.txt", "content survives");
});

test("busy is derived from the last projected row", () => {
  assert.equal(isBusy([]), false);
  assert.equal(isBusy([{ type: "user" }]), true);
  assert.equal(isBusy([{ type: "user" }, { type: "idle" }]), false);
  assert.equal(isBusy([{ type: "user" }, { type: "assistant", finish: "tool-calls" }]), false);
});
