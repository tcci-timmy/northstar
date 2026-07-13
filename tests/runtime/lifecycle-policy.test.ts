import assert from "node:assert/strict";
import test from "node:test";
import {
  activeLifecycleStates,
  defaultNextActionForLifecycle,
  defaultStageForLifecycle,
  isActiveLifecycleState,
  isTerminalLifecycleState,
  terminalLifecycleStates,
} from "../../src/runtime/lifecycle-policy.ts";

test("lifecycle policy classifies every active and terminal state", () => {
  for (const state of activeLifecycleStates) assert.equal(isActiveLifecycleState(state), true);
  for (const state of terminalLifecycleStates) assert.equal(isTerminalLifecycleState(state), true);
  assert.equal(isActiveLifecycleState(undefined), false);
  assert.equal(isActiveLifecycleState("completed"), false);
  assert.equal(isTerminalLifecycleState(null), false);
  assert.equal(isTerminalLifecycleState("running"), false);
});

test("lifecycle policy maps stage and next action defaults", () => {
  assert.equal(defaultStageForLifecycle("running"), "implementation");
  assert.equal(defaultStageForLifecycle("verifying"), "verification");
  assert.equal(defaultStageForLifecycle("verified"), "verification");
  assert.equal(defaultStageForLifecycle("release_pending"), "release");
  assert.equal(defaultStageForLifecycle("releasing"), "release");
  assert.equal(defaultStageForLifecycle("ready"), undefined);

  const actions: Record<string, string> = {
    ready: "queued",
    running: "wait artifact",
    verifying: "wait verifier",
    verified: "wait release",
    release_pending: "await approval",
    releasing: "wait release",
    exception: "reconcile",
    quarantined: "operator",
    completed: "done",
    failed: "terminal",
    cancelled: "terminal",
    unknown: "inspect",
  };
  for (const [state, action] of Object.entries(actions)) assert.equal(defaultNextActionForLifecycle(state), action);
});
