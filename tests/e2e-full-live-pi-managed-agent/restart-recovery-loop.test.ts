import assert from "node:assert/strict";
import test from "node:test";
import { managedPiLiveConfirmed, managedPiLiveRequested, requireManagedPiLiveEnv } from "./env.ts";
import { LIVE_TEST_TIMEOUT_MS, ManagedPiLiveHarness } from "./harness.ts";
import { recordManagedPiLiveCase } from "./metrics.ts";

test("real daemon restart reuses the persisted managed tree without duplicate runs", { skip: !managedPiLiveRequested() || !managedPiLiveConfirmed(), timeout: LIVE_TEST_TIMEOUT_MS }, async () => {
  const env = requireManagedPiLiveEnv();
  const harness = new ManagedPiLiveHarness(env);
  await harness.assertRealIssue(env.restartIssue);
  await harness.intakeIssue(env.restartIssue);
  const firstWatch = harness.startWatch();
  try {
    const before = await harness.waitForRunningDescendants(env.restartIssue, 2);
    await firstWatch.stop();
    const secondWatch = harness.startWatch();
    try {
      const after = await harness.waitForLifecycle(env.restartIssue, ["completed"], 60 * 60_000);
      assert.deepEqual(after.requiredTasks.map((task) => task.task_id).sort(), before.requiredTasks.map((task) => task.task_id).sort());
      assert.equal(new Set(after.runs.map((run) => run.run_id)).size, after.runs.length);
      assert.equal(after.stageTreeReconciledEvents >= 1, true);
      assert.equal(new Set(after.branchNames).size, after.branchNames.length);
      assert.equal(new Set(after.commitShas).size, after.commitShas.length);
      assert.equal(new Set(after.pullRequestsCreated).size, after.pullRequestsCreated.length);
      assert.equal(after.rawArtifactLeaks, 0);
      assert.equal(after.lifecycle, "completed");
      assert.equal(after.prState, "MERGED");
      const prNumber = Number(after.pullRequestsCreated[0]);
      const pullRequest = await harness.readPullRequest(prNumber);
      assert.equal(pullRequest.state, "MERGED");
      recordManagedPiLiveCase("restart", {
        issues_completed: 1,
        restart_recoveries: after.stageTreeReconciledEvents >= 1 ? 1 : 0,
        duplicate_runs: new Set(after.runs.map((run) => run.run_id)).size === after.runs.length ? 0 : 1,
        raw_artifact_leaks: after.rawArtifactLeaks,
      });
    } finally {
      await secondWatch.stop();
    }
  } finally {
    await firstWatch.stop();
  }
});
