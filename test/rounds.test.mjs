import test from "node:test";
import assert from "node:assert/strict";
import { shouldHold, releaseInput, isCut } from "../src/rounds.mjs";

test("a round is one model call: the second call is cut, never the first", () => {
  assert.equal(shouldHold(0), false);
  assert.equal(shouldHold(1), false);
  assert.equal(shouldHold(2), true);
  assert.equal(shouldHold(3), true);
  assert.equal(shouldHold(undefined), false);
});

test("only a cut round can be released, and it is released with no words", () => {
  assert.deepEqual(releaseInput({ interrupted: true }), { text: "", description: "lucid: next round" });
  assert.equal(releaseInput({ interrupted: false }), null);
});

test("a cut row is the aborted assistant message, not the tool row before it", () => {
  assert.equal(isCut({ type: "assistant", error: { type: "aborted", message: "Step interrupted" } }), true);
  assert.equal(isCut({ type: "assistant", finish: "tool-calls", error: null }), false);
  assert.equal(isCut({ type: "idle", outcome: "interrupted" }), false);
  assert.equal(isCut(null), false);
});
