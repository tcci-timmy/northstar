import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { FakeHostAdapter } from "../../src/adapters/host/fake.ts";
import type { IssuePacket } from "../../src/intake/types.ts";
import { issuePacketId } from "../../src/intake/types.ts";
import { applyRuntimeEvents, type RuntimeEvent } from "../../src/runtime/state-machine.ts";
import { SqliteControlPlaneStore } from "../../src/runtime/store.ts";
import type { IssueSnapshot, LifecycleState } from "../../src/types/control-plane.ts";
import { lifecycleStates } from "../../src/types/control-plane.ts";
import { loadWorkflow, type WorkflowDefinition } from "../../src/types/workflow.ts";

const testDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(testDir, "../..");

export interface E2ESummary {
  successful_full_cycle_workflows: number;
  total_scenarios: number;
  scenarios_passed: number;
  restart_recovery_completed: number;
  invalid_artifact_scenarios: number;
  workflows_completed: number;
  lifecycle_states_observed: number;
  new_domain_lifecycle_states: number;
  network_calls: number;
  live_credential_reads: number;
  coding_release_owner_leases: number;
  coding_release_child_run_records: number;
  coding_release_valid_child_artifacts: number;
  coding_release_confirmed_merge_facts: number;
  artifact_rejection_history_rows: number;
  retryable_projection_failures: number;
  retryable_effect_failures: number;
  post_completion_cleanup_failures_preserved: number;
  domain_full_cycle_workflows: number;
  domain_workflows_with_coding_role_chain: number;
}

export class OfflineE2EHarness {
  readonly dir: string;
  readonly dbPath: string;
  readonly store: SqliteControlPlaneStore;
  readonly host = new FakeHostAdapter();
  private readonly observedStates = new Set<LifecycleState>();
  private issueSequence = 1000;
  private readonly metrics: E2ESummary = {
    successful_full_cycle_workflows: 0,
    total_scenarios: 0,
    scenarios_passed: 0,
    restart_recovery_completed: 0,
    invalid_artifact_scenarios: 0,
    workflows_completed: 0,
    lifecycle_states_observed: 0,
    new_domain_lifecycle_states: 0,
    network_calls: 0,
    live_credential_reads: 0,
    coding_release_owner_leases: 0,
    coding_release_child_run_records: 0,
    coding_release_valid_child_artifacts: 0,
    coding_release_confirmed_merge_facts: 0,
    artifact_rejection_history_rows: 0,
    retryable_projection_failures: 0,
    retryable_effect_failures: 0,
    post_completion_cleanup_failures_preserved: 0,
    domain_full_cycle_workflows: 0,
    domain_workflows_with_coding_role_chain: 0,
  };

  private constructor(dir: string, store: SqliteControlPlaneStore) {
    this.dir = dir;
    this.dbPath = join(dir, "northstar-e2e.sqlite");
    this.store = store;
  }

  static async create(): Promise<OfflineE2EHarness> {
    const dir = await mkdtemp(join(tmpdir(), "northstar-e2e-"));
    const store = SqliteControlPlaneStore.open(join(dir, "northstar-e2e.sqlite"));
    return new OfflineE2EHarness(dir, store);
  }

  seedIssue(workflowId: string, title: string): IssueSnapshot {
    this.issueSequence += 1;
    const packet: IssuePacket = {
      issue_number: String(this.issueSequence),
      title,
      source: "local",
      source_url: `local://${workflowId}/${this.issueSequence}`,
      branch: `northstar/e2e-${this.issueSequence}`,
      base_branch: "main",
      labels: ["northstar:e2e", workflowId],
      dependencies: [],
      raw_text: title,
      ready_for_agent: true,
    };
    this.store.upsertIssuePacket(packet);
    const snapshot = this.store.getIssue(issuePacketId(packet));
    this.observe(snapshot);
    return snapshot;
  }

  workflow(fixtureName: string): WorkflowDefinition {
    return loadWorkflow(join(repoRoot, "tests/fixtures/workflows", fixtureName));
  }

  apply(issueId: string, workflow: WorkflowDefinition, events: RuntimeEvent[]): IssueSnapshot {
    const snapshot = this.store.getIssue(issueId);
    const result = applyRuntimeEvents(snapshot, workflow, events);
    this.store.appendHistoryBatchAndUpdateSnapshot(issueId, result.history, result.snapshot);
    this.observe(result.snapshot);
    this.countHistory(issueId);
    return result.snapshot;
  }

  async cleanup(): Promise<void> {
    this.store.close();
    await rm(this.dir, { recursive: true, force: true });
  }

  summary(): E2ESummary {
    return { ...this.metrics, lifecycle_states_observed: this.observedStates.size };
  }

  formatSummary(): string {
    const summary = this.summary();
    return [
      `workflows_completed=${summary.workflows_completed}/4`,
      `scenarios_passed=${summary.scenarios_passed}/6`,
      `network_calls=${summary.network_calls}`,
      `lifecycle_states_observed=${summary.lifecycle_states_observed}`,
      `artifact_rejections=${summary.artifact_rejection_history_rows}`,
      `restart_recovery_completed=${summary.restart_recovery_completed}`,
      `domain_workflows_completed=${summary.domain_full_cycle_workflows}`,
      `confirmed_merge_facts=${summary.coding_release_confirmed_merge_facts}`,
      `retryable_projection_failures=${summary.retryable_projection_failures}`,
      `retryable_effect_failures=${summary.retryable_effect_failures}`,
      `post_completion_cleanup_failures_preserved=${summary.post_completion_cleanup_failures_preserved}`,
    ].join(" ");
  }

  runCodingReleaseFullCycle(): Promise<void> {
    throw new Error("pending E2E scenario: runCodingReleaseFullCycle");
  }

  runCodingNoReleaseFullCycle(): Promise<void> {
    throw new Error("pending E2E scenario: runCodingNoReleaseFullCycle");
  }

  runContentCreationFullCycle(): Promise<void> {
    throw new Error("pending E2E scenario: runContentCreationFullCycle");
  }

  runOfficeReportFullCycle(): Promise<void> {
    throw new Error("pending E2E scenario: runOfficeReportFullCycle");
  }

  runRestartRecoveryScenario(): Promise<void> {
    throw new Error("pending E2E scenario: runRestartRecoveryScenario");
  }

  runInvalidArtifactScenario(): Promise<void> {
    throw new Error("pending E2E scenario: runInvalidArtifactScenario");
  }

  private observe(snapshot: IssueSnapshot): void {
    if (lifecycleStates.includes(snapshot.lifecycle_state)) {
      this.observedStates.add(snapshot.lifecycle_state);
    }
  }

  private countHistory(issueId: string): void {
    const history = this.store.listHistory(issueId);
    this.metrics.artifact_rejection_history_rows = history.filter((row) => row.event_type === "artifact_rejected").length;
    this.metrics.retryable_projection_failures = history.filter((row) => row.event_type === "projection_failed").length;
    this.metrics.retryable_effect_failures = history.filter((row) => row.event_type === "effect_failed_retryable").length;
    this.metrics.coding_release_confirmed_merge_facts = history.filter((row) => row.event_type === "release_completed").length;
  }
}

export async function createOfflineE2EHarness(): Promise<OfflineE2EHarness> {
  return await OfflineE2EHarness.create();
}
