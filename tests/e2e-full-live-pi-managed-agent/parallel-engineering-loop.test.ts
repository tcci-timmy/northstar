import assert from "node:assert/strict";
import test from "node:test";
import { managedPiLiveConfirmed, managedPiLiveRequested, requireManagedPiLiveEnv } from "./env.ts";
import { LIVE_TEST_TIMEOUT_MS, ManagedPiLiveHarness } from "./harness.ts";
import { recordManagedPiLiveCase } from "./metrics.ts";

test("real Pi root runs parallel children and completes through merge", { skip: !managedPiLiveRequested() || !managedPiLiveConfirmed(), timeout: LIVE_TEST_TIMEOUT_MS }, async () => {
  const env = requireManagedPiLiveEnv();
  const harness = new ManagedPiLiveHarness(env);
  const run = await harness.runIssue(env.parallelIssue, ["completed"]);
  const evidence = await harness.inspect(run.issueNumber);

  assert.equal(evidence.writeScopeConflictRejections >= 1, true);
  assert.equal(evidence.rootBeforeScopeCorrection, evidence.rootAfterScopeCorrection);
  assert.equal(evidence.requiredTasks.length >= 3, true);
  assert.equal(maxConcurrentIntervals(evidence.childIntervals) >= 2, true);
  assert.equal(evidence.dependencyBlockedTaskDispatchedEarly, false);
  assert.equal(evidence.barrierAdvancedWithActiveRequiredRun, false);
  assert.equal(evidence.passAssessment !== undefined, true);
  assert.equal(evidence.rawArtifactLeaks, 0);
  assert.equal(evidence.lifecycle, "completed");
  assert.equal(evidence.prState, "MERGED");
  const assessment = evidence.passAssessment as { requirements?: unknown; unresolved_defects?: unknown };
  assert.equal(Array.isArray(assessment.requirements), true);
  assert.equal((assessment.requirements as Array<{ evidence_refs?: unknown }>).every((item) => Array.isArray(item.evidence_refs) && item.evidence_refs.length > 0), true);
  assert.deepEqual(assessment.unresolved_defects, []);
  const prNumber = Number(evidence.pullRequestsCreated[0]);
  assert.equal(Number.isInteger(prNumber) && prNumber > 0, true);
  const pullRequest = await harness.readPullRequest(prNumber);
  assert.equal(pullRequest.state, "MERGED");
  assert.equal(typeof pullRequest.url, "string");
  assert.equal(pullRequest.headRefName, evidence.branchNames[0]);
  assert.equal((evidence.mergeSha ?? "").length > 0, true);
  assert.equal(objectValue(pullRequest.mergeCommit)?.oid, evidence.mergeSha);
  assert.equal(evidence.piSessionFiles.length >= 3, true);
  assert.equal(evidence.tokenUsageTotal > 0, true);
  recordManagedPiLiveCase("parallel", {
    issues_completed: 1,
    parallel_children_observed: maxConcurrentIntervals(evidence.childIntervals),
    duplicate_runs: new Set(evidence.runs.map((run) => run.run_id)).size === evidence.runs.length ? 0 : 1,
    raw_artifact_leaks: evidence.rawArtifactLeaks,
  });
});

function objectValue(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function maxConcurrentIntervals(intervals: Array<{ startedAt: string; endedAt?: string }>): number {
  const points = intervals.flatMap((interval) => [
    { at: Date.parse(interval.startedAt), delta: 1 },
    ...(interval.endedAt ? [{ at: Date.parse(interval.endedAt), delta: -1 }] : []),
  ]).sort((left, right) => left.at - right.at || right.delta - left.delta);
  let active = 0;
  let maximum = 0;
  for (const point of points) {
    active += point.delta;
    maximum = Math.max(maximum, active);
  }
  return maximum;
}
