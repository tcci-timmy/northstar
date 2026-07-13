import assert from "node:assert/strict";
import test from "node:test";
import { managedPiLiveConfirmed, managedPiLiveRequested, requireManagedPiLiveEnv } from "./env.ts";
import { LIVE_TEST_TIMEOUT_MS, ManagedPiLiveHarness } from "./harness.ts";
import { recordManagedPiLiveCase } from "./metrics.ts";

test("real malformed Pi root output exhausts retries and quarantines without a valid decision", { skip: !managedPiLiveRequested() || !managedPiLiveConfirmed(), timeout: LIVE_TEST_TIMEOUT_MS }, async () => {
  const env = requireManagedPiLiveEnv();
  const harness = new ManagedPiLiveHarness(env);
  const run = await harness.runIssue(env.invalidOutputIssue, ["quarantined"]);
  const evidence = await harness.inspect(run.issueNumber);
  assert.equal(evidence.configuredDecisionRetryAttempts !== undefined, true);
  assert.equal(evidence.realRootModelTurns, (evidence.configuredDecisionRetryAttempts ?? 0) + 1);
  assert.equal(evidence.rootDecisionRejectedEvents, (evidence.configuredDecisionRetryAttempts ?? 0) + 1);
  assert.equal(evidence.validRootDecisionArtifacts, 0);
  assert.equal(evidence.quarantineReason, "MANAGED_ROOT_DECISION_RETRIES_EXHAUSTED");
  assert.equal(evidence.lifecycle, "quarantined");
  assert.equal(evidence.rawArtifactLeaks, 0);
  assert.equal(evidence.pullRequestsCreated.length, 0);
  assert.equal((await harness.listPullRequestsForIssue(env.invalidOutputIssue)).length, 0);
  recordManagedPiLiveCase("invalid-output", {
    invalid_root_decisions_rejected: evidence.rootDecisionRejectedEvents,
    failure_cases_quarantined: evidence.lifecycle === "quarantined" ? 1 : 0,
    raw_artifact_leaks: evidence.rawArtifactLeaks,
  });
});
