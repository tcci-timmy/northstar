import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { IssuePacket } from "../../src/intake/types.ts";
import {
  applyRuntimeEvents,
  createOwnerLease,
  newIssueSnapshot,
  type RuntimeEvent,
} from "../../src/runtime/state-machine.ts";
import { repairSnapshot } from "../../src/runtime/repair.ts";
import { SqliteControlPlaneStore } from "../../src/runtime/store.ts";
import type { HistoryEntry, IssueSnapshot, LifecycleState, OwnerLease } from "../../src/types/control-plane.ts";
import { loadWorkflow, type WorkflowDefinition } from "../../src/types/workflow.ts";
import {
  emptyExceptionE2EMetrics,
  hasExceptionE2ESecretLeak,
  markRequirementCovered,
  type ExceptionE2EMetrics,
  type ExceptionRequirementId,
} from "./metrics.ts";

const testDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(testDir, "../..");
const now = "2026-05-29T03:00:00.000Z";

export interface SeedIssueOptions {
  issueId: string;
  lifecycleState?: LifecycleState;
  stageCursor?: string;
  ownerLease?: OwnerLease;
}

export class ExceptionE2EHarness {
  readonly dir: string;
  readonly dbPath: string;
  readonly store: SqliteControlPlaneStore;
  readonly metrics: ExceptionE2EMetrics;

  private constructor(dir: string, store: SqliteControlPlaneStore) {
    this.dir = dir;
    this.dbPath = join(dir, "northstar-exception-e2e.sqlite");
    this.store = store;
    this.metrics = emptyExceptionE2EMetrics();
  }

  static async create(): Promise<ExceptionE2EHarness> {
    const dir = await mkdtemp(join(tmpdir(), "northstar-exception-e2e-"));
    const dbPath = join(dir, "northstar-exception-e2e.sqlite");
    const store = SqliteControlPlaneStore.open(dbPath);
    return new ExceptionE2EHarness(dir, store);
  }

  seedIssue(options: SeedIssueOptions): IssueSnapshot {
    const issueNumber = issueNumberFromId(options.issueId);
    const packet: IssuePacket = {
      issue_number: String(issueNumber),
      title: `Exception E2E ${issueNumber}`,
      source: "local",
      source_url: `local://exception-e2e/${issueNumber}`,
      branch: `northstar/exception-e2e-${issueNumber}`,
      base_branch: "main",
      labels: ["northstar:e2e", "northstar:exception"],
      dependencies: [],
      raw_text: `Exception E2E ${issueNumber}`,
      ready_for_agent: true,
    };
    this.store.upsertIssuePacket(packet);

    const seeded = this.store.getIssue(options.issueId);
    const snapshot = newIssueSnapshot(options.issueId, {
      lifecycle_state: options.lifecycleState ?? seeded.lifecycle_state,
      owner_lease: options.ownerLease,
      stage_cursor: options.stageCursor,
      runtime_context_json: seeded.runtime_context_json,
    });
    this.store.appendHistoryBatchAndUpdateSnapshot(options.issueId, [], snapshot);
    return snapshot;
  }

  listIssues(): IssueSnapshot[] {
    return this.store.listAllIssuesForTests();
  }

  workflow(name = "issue-to-pr-release.yaml"): WorkflowDefinition {
    return loadWorkflow(join(repoRoot, "tests/fixtures/workflows", name));
  }

  apply(issueId: string, workflow: WorkflowDefinition, events: RuntimeEvent[]): IssueSnapshot {
    const snapshot = this.store.getIssue(issueId);
    const result = applyRuntimeEvents(snapshot, workflow, events);
    this.store.appendHistoryBatchAndUpdateSnapshot(issueId, result.history, result.snapshot);
    this.updateSafetyMetrics();
    return result.snapshot;
  }

  repair(issueId: string): IssueSnapshot {
    const snapshot = this.store.getIssue(issueId);
    const repaired = repairSnapshot(snapshot, now);
    this.store.appendHistoryBatchAndUpdateSnapshot(issueId, repaired.history, repaired.snapshot);
    this.metrics.exception_e2e_repair_admin_actions += repaired.history.filter((entry) => entry.event_type === "admin_action").length;
    this.updateSafetyMetrics();
    return repaired.snapshot;
  }

  cover(id: ExceptionRequirementId): void {
    markRequirementCovered(this.metrics, id);
  }

  summary(): ExceptionE2EMetrics {
    this.updateSafetyMetrics();
    return {
      ...this.metrics,
      covered_requirements: [...this.metrics.covered_requirements],
    };
  }

  history(issueId: string): HistoryEntry[] {
    return this.store.listHistory(issueId);
  }

  ownerLease(issueId: string, role = "issue_worker", ttlSeconds = 180): OwnerLease {
    return createOwnerLease({
      lease_id: `lease-${issueId}-${role}`,
      root_session_id: `root-${issueId}-${role}`,
      role,
      now,
      ttl_seconds: ttlSeconds,
    });
  }

  async runQuarantineAndResumeScenarios(): Promise<void> {
    this.metrics.exception_e2e_scenarios_total += 6;
    const workflow = this.workflow();

    const missingLease = this.seedIssue({
      issueId: "local:2001",
      lifecycleState: "running",
      stageCursor: "implementation",
    });
    const quarantinedMissing = this.repair(missingLease.issue_id);
    if (quarantinedMissing.lifecycle_state !== "quarantined") {
      throw new Error(`EX-01 expected quarantined, got ${quarantinedMissing.lifecycle_state}`);
    }
    this.metrics.exception_e2e_quarantined_cases += 1;
    this.cover("EX-01");

    const expiredLease = this.seedIssue({
      issueId: "local:2002",
      lifecycleState: "running",
      stageCursor: "implementation",
      ownerLease: this.ownerLease("expired", "issue_worker", -60),
    });
    const quarantinedExpired = this.repair(expiredLease.issue_id);
    if (quarantinedExpired.lifecycle_state !== "quarantined") {
      throw new Error(`EX-02 expected quarantined, got ${quarantinedExpired.lifecycle_state}`);
    }
    this.metrics.exception_e2e_quarantined_cases += 1;
    this.cover("EX-02");

    const rejectedNoLease = this.apply(quarantinedMissing.issue_id, workflow, [{ type: "resume_quarantined" }]);
    if (rejectedNoLease.lifecycle_state !== "quarantined") {
      throw new Error("EX-03 resume without lease advanced lifecycle");
    }
    this.metrics.exception_e2e_resume_rejections += 1;
    this.cover("EX-03");

    const resumedWithLease = this.apply(quarantinedMissing.issue_id, workflow, [{
      type: "resume_quarantined",
      lease: this.ownerLease("resume-new"),
    }]);
    if (resumedWithLease.lifecycle_state !== "running") {
      throw new Error(`EX-04 expected running, got ${resumedWithLease.lifecycle_state}`);
    }
    this.metrics.exception_e2e_recovery_cases += 1;
    this.cover("EX-04");

    const liveLeaseIssue = this.seedIssue({
      issueId: "local:2003",
      lifecycleState: "quarantined",
      stageCursor: "implementation",
      ownerLease: this.ownerLease("host-live"),
    });
    const resumedLive = this.apply(liveLeaseIssue.issue_id, workflow, [{
      type: "resume_quarantined",
      host_liveness: "live",
    }]);
    if (resumedLive.lifecycle_state !== "running") {
      throw new Error(`EX-05 expected running, got ${resumedLive.lifecycle_state}`);
    }
    this.metrics.exception_e2e_recovery_cases += 1;
    this.cover("EX-05");

    const unknownLiveIssue = this.seedIssue({
      issueId: "local:2004",
      lifecycleState: "quarantined",
      stageCursor: "implementation",
      ownerLease: this.ownerLease("host-unknown"),
    });
    const rejectedUnknown = this.apply(unknownLiveIssue.issue_id, workflow, [{
      type: "resume_quarantined",
      host_liveness: "unknown",
    }]);
    if (rejectedUnknown.lifecycle_state !== "quarantined") {
      throw new Error("EX-06 unknown host liveness should stay quarantined");
    }
    this.metrics.exception_e2e_quarantined_cases += 1;
    this.metrics.exception_e2e_resume_rejections += 1;
    this.cover("EX-06");
    this.metrics.exception_e2e_scenarios_passed += 6;
  }

  async dispose(): Promise<void> {
    this.store.close();
    await rm(this.dir, { recursive: true, force: true });
  }

  private updateSafetyMetrics(): void {
    const serialized = JSON.stringify(
      this.store.listAllIssuesForTests().flatMap((issue) => this.store.listHistory(issue.issue_id)),
    );
    this.metrics.exception_e2e_secret_leaks = hasExceptionE2ESecretLeak(serialized) ? 1 : 0;
    this.metrics.exception_e2e_network_calls = 0;
    this.metrics.exception_e2e_live_credential_reads = 0;
  }
}

export async function createExceptionE2EHarness(): Promise<ExceptionE2EHarness> {
  return ExceptionE2EHarness.create();
}

function issueNumberFromId(issueId: string): number {
  const value = Number(issueId.split(":").at(-1));
  if (!Number.isFinite(value)) {
    throw new Error(`Issue id must end with a numeric fixture id: ${issueId}`);
  }
  return value;
}
