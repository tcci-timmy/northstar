import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { SqliteControlPlaneStore } from "../../src/runtime/store.ts";
import { FakeHostAdapter } from "../../src/adapters/host/fake.ts";
import { FakeDomainDriver } from "../../src/orchestrator/domain-driver.ts";
import { createProductionOrchestrator } from "../../src/orchestrator/cycle.ts";
import { formatManualCliSummary, assertManualCliMetrics } from "../../src/orchestrator/metrics.ts";

test("manual orchestrator runs one issue from intake to completed", async () => {
  const dir = await mkdtemp(join(tmpdir(), "northstar-orchestrator-cli-"));
  const store = SqliteControlPlaneStore.open(join(dir, "control-plane.sqlite"));
  try {
    const orchestrator = createProductionOrchestrator({
      store,
      host: new FakeHostAdapter(),
      domain: new FakeDomainDriver(),
      workflowPath: "tests/fixtures/workflows/issue-to-pr-release.yaml",
      now: () => "2026-05-30T00:00:00.000Z",
      leaseTimeoutSeconds: 600,
      roleOverrides: {},
    });

    await orchestrator.intakeIssue({
      issueNumber: 101,
      title: "Manual CLI smoke",
      body: "---\ndepends_on: []\npriority: 1\n---\nBody",
      sourceUrl: "https://github.test/issues/101",
      labels: ["northstar:ready"],
    });
    await orchestrator.startIssue({ issueId: "github:101" });
    await orchestrator.reconcileIssue({ issueId: "github:101" });
    await orchestrator.releaseIssue({ issueId: "github:101", autoRelease: false });
    const inspect = orchestrator.inspectIssue({ issueId: "github:101" });
    const metrics = orchestrator.metrics();

    assert.equal(store.getIssue("github:101").lifecycle_state, "completed");
    assert.equal(inspect.lifecycle_state, "completed");
    assert.equal(inspect.fields_present >= 8, true);
    assertManualCliMetrics(metrics.manual);
    assert.match(formatManualCliSummary(metrics.manual), /manual_cli_completed_issues=1/);
  } finally {
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});
