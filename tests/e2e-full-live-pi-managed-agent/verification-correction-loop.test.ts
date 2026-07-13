import assert from "node:assert/strict";
import test from "node:test";
import { managedPiLiveConfirmed, managedPiLiveRequested, requireManagedPiLiveEnv } from "./env.ts";
import { LIVE_TEST_TIMEOUT_MS, ManagedPiLiveHarness } from "./harness.ts";
import { recordManagedPiLiveCase } from "./metrics.ts";

test("real verifier failure returns to the original implementation sessions and merges after correction", { skip: !managedPiLiveRequested() || !managedPiLiveConfirmed(), timeout: LIVE_TEST_TIMEOUT_MS }, async () => {
  const env = requireManagedPiLiveEnv();
  const harness = new ManagedPiLiveHarness(env);
  const run = await harness.runCorrectionIssue(env.correctionIssue);
  const evidence = await harness.inspect(run.issueNumber);

  assert.equal(typeof run.originalTestCommand, "string");
  assert.notEqual(run.originalTestCommand, "node -e \"process.exit(1)\"");
  assert.equal(evidence.verificationFailures >= 1, true);
  assert.equal(evidence.rootBeforeScopeCorrection, evidence.rootAfterScopeCorrection);
  assert.equal(evidence.responsibleChildBeforeFailure, evidence.responsibleChildAfterFailure);
  assert.equal(evidence.verificationRootBeforeCorrection, evidence.verificationRootAfterCorrection);
  assert.equal(evidence.correctionRounds >= 1, true);
  assert.equal(evidence.verificationReturns >= 1, true);
  assert.equal(evidence.finalTestsPassed, true);
  assert.equal(evidence.rawArtifactLeaks, 0);
  assert.equal(evidence.lifecycle, "completed");
  assert.equal(evidence.prState, "MERGED");
  const prNumber = Number(evidence.pullRequestsCreated[0]);
  const pullRequest = await harness.readPullRequest(prNumber);
  assert.equal(pullRequest.state, "MERGED");
  assert.equal(objectValue(pullRequest.mergeCommit)?.oid, evidence.mergeSha);
  assert.equal((evidence.mergeSha ?? "").length > 0, true);
  recordManagedPiLiveCase("correction", {
    issues_completed: 1,
    roots_resumed: evidence.rootResumedEvents,
    original_children_resumed: evidence.originalChildResumedEvents,
    verification_returns: evidence.verificationReturns,
    raw_artifact_leaks: evidence.rawArtifactLeaks,
  });
});

function objectValue(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
