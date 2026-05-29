import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IssuePacket } from "../../src/intake/types.ts";
import {
  applyRuntimeEvents,
  createOwnerLease,
  newIssueSnapshot,
  type RuntimeEvent,
} from "../../src/runtime/state-machine.ts";
import { SqliteControlPlaneStore } from "../../src/runtime/store.ts";
import type { IssueSnapshot, LifecycleState, OwnerLease } from "../../src/types/control-plane.ts";
import type { WorkflowDefinition } from "../../src/types/workflow.ts";
import { emptyExceptionE2EMetrics, type ExceptionE2EMetrics } from "./metrics.ts";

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

  apply(issueId: string, workflow: WorkflowDefinition, events: RuntimeEvent[]): IssueSnapshot {
    const snapshot = this.store.getIssue(issueId);
    const result = applyRuntimeEvents(snapshot, workflow, events);
    this.store.appendHistoryBatchAndUpdateSnapshot(issueId, result.history, result.snapshot);
    return result.snapshot;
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

  async dispose(): Promise<void> {
    this.store.close();
    await rm(this.dir, { recursive: true, force: true });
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
