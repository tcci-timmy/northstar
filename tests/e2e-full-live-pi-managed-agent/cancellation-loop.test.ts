import assert from "node:assert/strict";
import test from "node:test";
import { managedPiLiveConfirmed, managedPiLiveRequested, requireManagedPiLiveEnv } from "./env.ts";
import { LIVE_TEST_TIMEOUT_MS, ManagedPiLiveHarness } from "./harness.ts";
import { recordManagedPiLiveCase } from "./metrics.ts";

test("real quarantine cancels the Pi managed tree and leaves no active descendants", { skip: !managedPiLiveRequested() || !managedPiLiveConfirmed(), timeout: LIVE_TEST_TIMEOUT_MS }, async () => {
  const env = requireManagedPiLiveEnv();
  const harness = new ManagedPiLiveHarness(env);
  await harness.assertRealIssue(env.cancellationIssue);
  await harness.intakeIssue(env.cancellationIssue);
  const watch = harness.startWatch();
  try {
    await harness.waitForRunningDescendants(env.cancellationIssue, 2);
    await harness.runCli(["quarantine", "--config", env.configPath, "--issue", String(env.cancellationIssue), "--reason", "Real managed-tree cancellation qualification"]);
    const evidence = await harness.waitForLifecycle(env.cancellationIssue, ["quarantined"], 60 * 60_000);
    assert.equal(evidence.stageTreeCancellationRequested, 1);
    assert.equal(evidence.stageTreeCancelled, 1);
    assert.equal(evidence.descendantsRunningAfterCancellation, 0);
    assert.equal(evidence.descendantsQueuedAfterCancellation, 0);
    assert.equal(evidence.barrierAdvancedAfterCancellation, false);
    assert.equal(evidence.realPiAbortSettled, true);
    assert.equal(evidence.rawArtifactLeaks, 0);
    assert.equal(evidence.pullRequestsCreated.length, 0);
    assert.equal((await harness.listPullRequestsForIssue(env.cancellationIssue)).length, 0);
    recordManagedPiLiveCase("cancellation", {
      cancelled_trees: evidence.stageTreeCancelled,
      active_descendants_after_cancel: evidence.descendantsRunningAfterCancellation + evidence.descendantsQueuedAfterCancellation,
      failure_cases_quarantined: evidence.lifecycle === "quarantined" ? 1 : 0,
      raw_artifact_leaks: evidence.rawArtifactLeaks,
    });
  } finally {
    await watch.stop();
  }
});
