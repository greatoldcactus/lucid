// Pure round bookkeeping: when to cut a round, what input releases the next one.
//
// Lucid does not cap the agent any more. opencode injects "CRITICAL - MAXIMUM STEPS
// REACHED" into its own request whenever agent.steps is set and the call index reaches
// it, which then dictates the model's next turn. So the cap is gone and lucid holds the
// round from outside instead: the model gets exactly one call per input, with tools
// always live and nothing injected.

// A round is one model call. Call 1 runs with tools; the moment a second call starts the
// round is over and lucid interrupts it, before it can produce anything but its first
// tokens. Tools called by call 1 have already finished and kept their results: opencode
// only starts the next step once the step's tool calls are settled.
export const HOLD_AT_STEP = 2;

export function shouldHold(stepIndex) {
  return Number.isFinite(stepIndex) && stepIndex >= HOLD_AT_STEP;
}

// Releasing the next round is an empty synthetic input, and nothing else. opencode
// resumes the interrupted step with it: measured, the model picks the work up with no
// added words in its context.
//
// Nothing to release when the round was not cut. A round that ended by itself (the model
// stopped calling tools) has no interrupted step to resume, so the only input that would
// move it is a nudge - and a nudge is a word the model then reasons about ("The user says
// 'continue'..." in place of continuing). That word is what the cut exists to avoid, so
// there is no release at all: the user speaks, or nothing happens.
export function releaseInput({ interrupted }) {
  return interrupted ? { text: "", description: "lucid: next round" } : null;
}

// A row lucid or the stop button cut: an assistant message that never finished.
export function isCut(row) {
  return Boolean(row) && row.type === "assistant" && row.error?.type === "aborted";
}
