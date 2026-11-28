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

// Releasing the next round:
// - the round was cut (lucid held it, or the user pressed stop) -> an empty synthetic
//   input. opencode resumes the interrupted step: measured, the model picks the work up
//   with no added words in its context.
// - the round ended by itself (the model stopped) -> there is nothing to resume, so a
//   plain "continue" is the only thing that makes it take another look.
export function releaseInput({ interrupted }) {
  return interrupted
    ? { text: "", description: "lucid: next round" }
    : { text: "continue", description: "lucid: next round" };
}

// A row lucid or the stop button cut: an assistant message that never finished.
export function isCut(row) {
  return Boolean(row) && row.type === "assistant" && row.error?.type === "aborted";
}
