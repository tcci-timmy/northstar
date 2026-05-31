import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWatchOrchestratorRunner, runWatchCycleWithProductionIntake } from "../../src/cli/watch-command.ts";
import { createProductionOrchestrator, type ProductionObservability } from "../../src/orchestrator/cycle.ts";
import { FakeDomainDriver } from "../../src/orchestrator/domain-driver.ts";
import { SqliteControlPlaneStore } from "../../src/runtime/store.ts";
import type { HostAdapter, StartBackgroundChildRequest, StartRootSessionRequest } from "../../src/types/host.ts";

test("watch delegates business flow to orchestrator runner", async () => {
  const calls: string[] = [];
  const runner = createWatchOrchestratorRunner({
    runCycle: async () => {
      calls.push("orchestrator.runCycle");
      return {
        activeIssues: 2,
        effectsStarted: 1,
        summary: {
          watch_cycles_completed: 1,
          watch_intake_processed: 1,
          watch_issues_started: 1,
          watch_secret_leaks: 0,
        },
      };
    },
  });

  const result = await runner();
  assert.equal(result.activeIssues, 2);
  assert.equal(result.effectsStarted, 1);
  assert.deepEqual(calls, ["orchestrator.runCycle"]);
});

test("watch intakes ready github issues before running cycle", async () => {
  const calls: string[] = [];
  const result = await runWatchCycleWithProductionIntake({
    listReadyIssues: async () => [
      readyIssue({ number: 2, title: "Second" }),
      readyIssue({ number: 1, title: "First" }),
    ],
    orchestrator: {
      intakeIssue: async (input) => {
        calls.push(`intake:${input.issueNumber}`);
      },
      runCycle: async () => ({ activeIssues: 2, effectsStarted: 1, historyRows: 3 }),
    },
    maxStarts: 1,
    autoRelease: false,
  });

  assert.deepEqual(calls, ["intake:1", "intake:2"]);
  assert.equal(result.activeIssues, 2);
  assert.equal(result.historyRows, 3);
});

test("watch skips github ready issue discovery when intake is disabled", async () => {
  let listed = 0;
  const result = await runWatchCycleWithProductionIntake({
    intakeEnabled: false,
    listReadyIssues: async () => {
      listed += 1;
      return [readyIssue({ number: 1, title: "Skipped" })];
    },
    orchestrator: {
      intakeIssue: async () => {
        throw new Error("intake should not run when disabled");
      },
      runCycle: async () => ({ activeIssues: 1, effectsStarted: 0, historyRows: 2 }),
    },
    maxStarts: 1,
    autoRelease: false,
  });

  assert.equal(listed, 0);
  assert.equal(result.activeIssues, 1);
  assert.equal(result.historyRows, 2);
});

test("production orchestrator syncs Project fields at each lifecycle transition", async () => {
  const dir = await mkdtemp(join(tmpdir(), "northstar-watch-project-sync-"));
  const store = SqliteControlPlaneStore.open(join(dir, "control-plane.sqlite"));
  const projectSyncs: Array<{ issueNumber: number; lifecycleState: string; fields?: Record<string, unknown> }> = [];
  const observability: ProductionObservability = {
    async trySyncIssueProgress() {
      return { status: "success", mutates_lifecycle: false };
    },
    async syncProjectFields(input) {
      projectSyncs.push(input);
      return { status: "success", mutates_lifecycle: false };
    },
  };

  try {
    const orchestrator = createProductionOrchestrator({
      store,
      host: new DeterministicHost(),
      domain: new FakeDomainDriver(),
      workflowPath: "tests/fixtures/workflows/issue-to-pr-release.yaml",
      now: () => "2026-05-31T00:00:00.000Z",
      leaseTimeoutSeconds: 600,
      roleOverrides: {},
      observability,
    });

    await orchestrator.intakeIssue({
      issueNumber: 42,
      title: "Project sync transitions",
      body: "Make Project projection complete",
      sourceUrl: "https://github.test/owner/repo/issues/42",
      labels: ["northstar:ready"],
    });
    await orchestrator.startIssue({ issueId: "github:42" });
    await orchestrator.reconcileIssue({ issueId: "github:42" });
    await orchestrator.releaseIssue({ issueId: "github:42", autoRelease: true });

    const byLifecycle = new Map(projectSyncs.map((sync) => [sync.lifecycleState, sync]));
    assert.deepEqual([...byLifecycle.keys()], [
      "ready",
      "running",
      "verifying",
      "verified",
      "release_pending",
      "completed",
    ]);
    assert.equal(byLifecycle.get("ready")?.fields?.["Northstar Lifecycle"], "ready");
    assert.equal(byLifecycle.get("running")?.fields?.Status, "In Progress");
    assert.equal(byLifecycle.get("verifying")?.fields?.Status, "In Review");
    assert.equal(byLifecycle.get("verified")?.fields?.Status, "Ready to Release");
    assert.equal(byLifecycle.get("release_pending")?.fields?.Status, "Releasing");
    assert.equal(byLifecycle.get("completed")?.fields?.Status, "Done");
    assert.equal(byLifecycle.get("completed")?.fields?.["PR URL"], "https://github.test/github:42/pull/1");
    assert.equal(byLifecycle.get("completed")?.fields?.["Merge SHA"], "merge-1");
    assert.equal(orchestrator.metrics().manual.github_project_items_synced, 6);
    assert.equal(orchestrator.metrics().manual.github_project_lifecycle_completed, 1);
    assert.equal(orchestrator.metrics().manual.github_project_status_done, 1);
    assert.equal(orchestrator.metrics().manual.github_project_pr_urls_synced, 4);
    assert.equal(orchestrator.metrics().manual.github_project_merge_shas_synced, 1);
    assert.equal(orchestrator.metrics().manual.github_project_status_mismatches, 0);
    assert.equal(orchestrator.metrics().manual.github_projection_failures_retryable, 0);
    assert.equal(orchestrator.metrics().manual.github_projection_failures_do_not_mutate_lifecycle, 0);
  } finally {
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

class DeterministicHost implements HostAdapter {
  private root = 0;
  private child = 0;

  startRootSession(_request: StartRootSessionRequest) {
    this.root += 1;
    return { root_session_id: `root-${this.root}` };
  }

  recordHeartbeat() {
    return { status: "recorded" as const };
  }

  startBackgroundChild(request: StartBackgroundChildRequest) {
    this.child += 1;
    return {
      child_run_id: `child-${this.child}`,
      root_session_id: request.root_session_id,
      session_id: `session-${this.child}`,
      status: "running" as const,
      agent: "test",
      load_skills: [],
    };
  }

  readRootStatus() {
    return { status: "live" as const };
  }

  readChildStatus() {
    return { status: "running" };
  }

  resumeHint(rootSessionId: string) {
    return `resume ${rootSessionId}`;
  }

  capabilities() {
    return ["test"];
  }
}

function readyIssue(input: { number: number; title: string }) {
  return {
    issueId: `github:${input.number}`,
    number: input.number,
    title: input.title,
    body: `Body ${input.number}`,
    sourceUrl: `https://github.test/issues/${input.number}`,
    labels: ["northstar:ready"],
    dependencies: [],
    dependencyDiscovery: {
      markerDependencies: [],
      nativeLinkedIssueDependencies: [],
      nativeLinkedIssueDependenciesDiscovered: 0,
      duplicatesRemoved: 0,
      nativeLinkedIssueApiFailureRetryable: 0,
      nativeLinkedIssueApiFailureDoesNotFailLifecycle: 1 as const,
    },
  };
}
