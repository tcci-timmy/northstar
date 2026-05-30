import test from "node:test";
import assert from "node:assert/strict";
import { FakeDomainDriver } from "../../src/orchestrator/domain-driver.ts";

test("fake domain driver records software-dev PR release operations", async () => {
  const driver = new FakeDomainDriver();
  const prepared = await driver.prepareStage({
    issueId: "github:1",
    issueNumber: 1,
    stageName: "implementation",
    roleName: "issue_worker",
  });
  const pr = await driver.finalizeWorkerArtifact({
    issueId: "github:1",
    branch: prepared.branch,
    changedFiles: ["src/example.ts"],
  });
  const release = await driver.releaseVerifiedItem({ issueId: "github:1", prNumber: pr.prNumber });

  assert.equal(prepared.worktreePath.endsWith("/github-1"), true);
  assert.equal(pr.prNumber, 1);
  assert.equal(release.confirmed, true);
  assert.equal(driver.metrics.domain_driver_dispatches, 3);
});
