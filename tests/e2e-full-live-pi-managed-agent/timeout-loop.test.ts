import assert from "node:assert/strict";
import test from "node:test";
import { managedPiLiveConfirmed, managedPiLiveRequested, requireManagedPiLiveEnv } from "./env.ts";
import { LIVE_TEST_TIMEOUT_MS, ManagedPiLiveHarness } from "./harness.ts";
import { recordManagedPiLiveCase } from "./metrics.ts";

test("real Pi child timeout aborts the descendant and quarantines without a pull request", { skip: !managedPiLiveRequested() || !managedPiLiveConfirmed(), timeout: LIVE_TEST_TIMEOUT_MS }, async () => {
  const env = requireManagedPiLiveEnv();
  const harness = new ManagedPiLiveHarness(env);
  const run = await harness.runIssue(env.timeoutIssue, ["quarantined"]);
  const evidence = await harness.inspect(run.issueNumber);
  assert.equal(evidence.realChildStarted, true);
  assert.equal(evidence.realChildCommandObserved, true);
  assert.equal(evidence.childTimeoutEvents >= 1, true);
  assert.equal(evidence.realPiAbortSettled, true);
  assert.equal(evidence.descendantsRunningAfterCancellation, 0);
  assert.equal(evidence.exceptionPolicyApplied, true);
  assert.equal(evidence.lifecycle, "quarantined");
  assert.equal(evidence.rawArtifactLeaks, 0);
  assert.equal(evidence.pullRequestsCreated.length, 0);
  assert.equal((await harness.listPullRequestsForIssue(env.timeoutIssue)).length, 0);
  recordManagedPiLiveCase("timeout", {
    timed_out_children: evidence.childTimeoutEvents,
    failure_cases_quarantined: evidence.lifecycle === "quarantined" ? 1 : 0,
    raw_artifact_leaks: evidence.rawArtifactLeaks,
  });
});
