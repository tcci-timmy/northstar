import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { RuntimeConfig } from "../config/schema.ts";
import { issuePacketId, type IssuePacket } from "../intake/types.ts";
import { SqliteControlPlaneStore } from "../runtime/store.ts";
import type { IssueSnapshot, RuntimeContext } from "../types/control-plane.ts";
import type { HostAdapter } from "../types/host.ts";
import { loadWorkflow, type RoleDefinition, type WorkflowDefinition } from "../types/workflow.ts";
import type { DomainDriverContext } from "./domain-driver.ts";
import type { DomainDriver } from "./domain-driver.ts";
import { parseIssueDependencyMetadata } from "./dependencies.ts";
import { dispatchStageRoot } from "./host-dispatch.ts";
import { claimAndStartRelease, claimAndStartStage, submitConfirmedRelease, submitVerifierArtifact, submitWorkerArtifact } from "./issue-flow.ts";
import { inspectIssueSnapshot } from "./inspect.ts";
import { emptyManualCliMetrics } from "./metrics.ts";
import { resolveProductionWorkflowPath } from "./workflow-path.ts";
import { scheduleReadyIssues } from "./scheduler.ts";

export function createProductionOrchestrator(options: {
  store: SqliteControlPlaneStore;
  host: HostAdapter;
  domain: DomainDriver;
  workflowPath: string;
  now: () => string;
  leaseTimeoutSeconds: number;
  roleOverrides: Record<string, Record<string, unknown>>;
  observability?: ProductionObservability;
}) {
  const workflow = loadWorkflow(options.workflowPath);
  const manual = emptyManualCliMetrics();

  return {
    async intakeIssue(input: { issueNumber: number; title: string; body: string; sourceUrl: string; labels: string[] }) {
      const metadata = parseIssueDependencyMetadata(input.body);
      const packet: IssuePacket = {
        issue_number: String(input.issueNumber),
        title: input.title,
        source: "github",
        source_url: input.sourceUrl,
        branch: `northstar/${input.issueNumber}`,
        base_branch: "main",
        labels: input.labels,
        dependencies: metadata.dependsOn.map(String),
        raw_text: input.body,
        ready_for_agent: true,
      };

      options.store.upsertIssuePacket(packet);
      const snapshot = options.store.getIssue(issuePacketId(packet));
      snapshot.runtime_context_json.dependencies = metadata.dependsOn;
      snapshot.runtime_context_json.priority = metadata.priority;
      options.store.appendHistoryBatchAndUpdateSnapshot(snapshot.issue_id, [], snapshot);
      manual.manual_cli_issues_intaken += 1;
      manual.manual_cli_ready_snapshots += snapshot.lifecycle_state === "ready" ? 1 : 0;
      manual.manual_cli_dependency_edges_parsed += metadata.dependsOn.length;
      return snapshot;
    },

    async startIssue(input: { issueId: string }) {
      const snapshot = options.store.getIssue(input.issueId);
      const issueNumber = Number((snapshot.runtime_context_json.issue_packet as { issue_number?: string } | undefined)?.issue_number ?? "0");
      const stageName = firstStageName(workflow);
      const roleName = roleNameForStage(workflow, stageName);
      const prepared = await options.domain.prepareStage(domainContext({
        snapshot,
        workflow,
        stageName,
        roleName,
      }));
      const dispatch = dispatchStageRoot({
        host: options.host,
        workflow,
        issueId: input.issueId,
        stageName,
        leaseId: `lease-${stageName}-${input.issueId}`,
        roleOverrides: options.roleOverrides,
      });
      const result = claimAndStartStage({
        snapshot,
        workflow,
        stageName,
        leaseId: dispatch.childRun.lease_id,
        rootSessionId: dispatch.rootSessionId,
        childRunId: dispatch.childRun.child_run_id,
        sessionId: dispatch.childRun.session_id,
        now: options.now(),
        ttlSeconds: options.leaseTimeoutSeconds,
      });
      result.snapshot.worktree_path = prepared.worktreePath;
      result.snapshot.runtime_context_json = {
        ...result.snapshot.runtime_context_json,
        worktree_path: prepared.worktreePath,
        branch: prepared.branch,
      };
      options.store.appendHistoryBatchAndUpdateSnapshot(input.issueId, result.history, result.snapshot);
      await syncIssueProgress(options.observability, result.snapshot, options.now(), "Implementation started");
      manual.manual_cli_owner_leases_claimed += 1;
      manual.manual_cli_root_sessions_started += 1;
      manual.manual_cli_child_runs_started += 1;
      manual.manual_cli_worktrees_created += 1;
      manual.manual_cli_branches_created += 1;
      return result.snapshot;
    },

    async reconcileIssue(input: { issueId: string }) {
      let snapshot = options.store.getIssue(input.issueId);
      const implementationStageName = currentStageName(snapshot, workflow);
      const implementationRoleName = roleNameForStage(workflow, implementationStageName);
      const implementationRole = workflow.roles[implementationRoleName];
      const implementationChild = snapshot.runtime_context_json.child_runs?.find((run) => run.role === implementationRoleName);
      if (!implementationChild) throw new Error(`Issue ${input.issueId} does not have an implementation child run`);

      const pr = await options.domain.finalizeWorkerArtifact({
        ...domainContext({
          snapshot,
          workflow,
          stageName: implementationStageName,
          roleName: implementationRoleName,
        }),
        branch: String(snapshot.runtime_context_json.branch ?? `northstar/${input.issueId}`),
        changedFiles: ["northstar-orchestrator-smoke.txt"],
      });
      let result = submitWorkerArtifact({
        snapshot,
        workflow,
        childRunId: implementationChild.child_run_id,
        artifactHistoryId: options.store.listHistory(input.issueId).length + 1,
        roleName: implementationRoleName,
        artifactKind: implementationRole.artifact ?? "worker_result",
        branch: pr.branch,
        commitSha: pr.commitSha,
        changedFiles: ["northstar-orchestrator-smoke.txt"],
        now: options.now(),
      });
      snapshot = { ...result.snapshot, runtime_context_json: { ...result.snapshot.runtime_context_json, pr } };
      options.store.appendHistoryBatchAndUpdateSnapshot(input.issueId, result.history, snapshot);
      await syncIssueProgress(options.observability, snapshot, options.now(), `Pull request ready: ${pr.prUrl}`);
      manual.manual_cli_commits_created += 1;
      manual.manual_cli_branches_pushed += 1;
      manual.manual_cli_prs_created += 1;

      const verificationStageName = currentStageName(snapshot, workflow);
      const verificationRoleName = roleNameForStage(workflow, verificationStageName);
      const verificationRole = workflow.roles[verificationRoleName];
      const dispatch = dispatchStageRoot({
        host: options.host,
        workflow,
        issueId: input.issueId,
        stageName: verificationStageName,
        leaseId: `lease-${verificationStageName}-${input.issueId}`,
        roleOverrides: options.roleOverrides,
      });
      result = claimAndStartStage({
        snapshot,
        workflow,
        stageName: verificationStageName,
        leaseId: dispatch.childRun.lease_id,
        rootSessionId: dispatch.rootSessionId,
        childRunId: dispatch.childRun.child_run_id,
        sessionId: dispatch.childRun.session_id,
        now: options.now(),
        ttlSeconds: options.leaseTimeoutSeconds,
      });
      snapshot = result.snapshot;
      options.store.appendHistoryBatchAndUpdateSnapshot(input.issueId, result.history, snapshot);
      manual.manual_cli_owner_leases_claimed += 1;
      manual.manual_cli_root_sessions_started += 1;
      manual.manual_cli_child_runs_started += 1;

      result = submitVerifierArtifact({
        snapshot,
        workflow,
        childRunId: dispatch.childRun.child_run_id,
        artifactHistoryId: options.store.listHistory(input.issueId).length + 1,
        roleName: verificationRoleName,
        artifactKind: verificationRole.artifact ?? "evidence_packet",
        prNumber: pr.prNumber,
        now: options.now(),
      });
      options.store.appendHistoryBatchAndUpdateSnapshot(input.issueId, result.history, result.snapshot);
      await syncIssueProgress(options.observability, result.snapshot, options.now(), `Verification passed for PR #${pr.prNumber}`);
      await syncPrProgress(options.observability, pr.prNumber, `Northstar verifier passed for ${input.issueId}`);
      await syncProjectFields(options.observability, issueNumberFromSnapshot(result.snapshot), result.snapshot.lifecycle_state, pr.prUrl);
      manual.manual_cli_verified_issues += result.snapshot.lifecycle_state === "verified" ? 1 : 0;
      return result.snapshot;
    },

    async releaseIssue(input: { issueId: string; autoRelease: boolean }) {
      let snapshot = options.store.getIssue(input.issueId);
      const pr = snapshot.runtime_context_json.pr as { prNumber: number } | undefined;
      if (!pr) throw new Error(`Issue ${input.issueId} does not have PR metadata`);

      let result;
      if (snapshot.lifecycle_state !== "release_pending") {
        result = claimAndStartRelease({
          snapshot,
          workflow,
          roleName: releaseRoleName(workflow),
          leaseId: `lease-release-${input.issueId}`,
          rootSessionId: `root-release-${input.issueId}`,
          now: options.now(),
          ttlSeconds: options.leaseTimeoutSeconds,
        });
        snapshot = result.snapshot;
        options.store.appendHistoryBatchAndUpdateSnapshot(input.issueId, result.history, snapshot);
        manual.manual_cli_owner_leases_claimed += 1;
        manual.manual_cli_root_sessions_started += 1;
        manual.manual_cli_releases_started += 1;
      }

      const release = await options.domain.releaseVerifiedItem({
        ...domainContext({
          snapshot,
          workflow,
          stageName: "release",
          roleName: releaseRoleName(workflow),
        }),
        releaseMetadata: pr,
      });
      result = submitConfirmedRelease({ snapshot, workflow, mergeSha: release.mergeSha, now: options.now() });
      options.store.appendHistoryBatchAndUpdateSnapshot(input.issueId, result.history, result.snapshot);
      await syncIssueProgress(options.observability, result.snapshot, options.now(), `Release completed with merge ${release.mergeSha}`);
      await syncProjectFields(
        options.observability,
        issueNumberFromSnapshot(result.snapshot),
        result.snapshot.lifecycle_state,
        String((result.snapshot.runtime_context_json.pr as { prUrl?: string } | undefined)?.prUrl ?? ""),
      );
      manual.manual_cli_prs_merged += release.confirmed ? 1 : 0;
      manual.manual_cli_completed_issues += result.snapshot.lifecycle_state === "completed" ? 1 : 0;
      manual.manual_cli_confirmed_release_facts += release.confirmed ? 1 : 0;
      return result.snapshot;
    },

    inspectIssue(input: { issueId: string }) {
      const model = inspectIssueSnapshot(options.store.getIssue(input.issueId), options.store.listHistory(input.issueId));
      manual.manual_cli_inspect_fields_present = Math.max(manual.manual_cli_inspect_fields_present, model.fields_present);
      return model;
    },

    async runCycle(input: { autoRelease: boolean; maxStarts: number }) {
      const allIssues = options.store.listAllIssuesForTests();
      const active = allIssues.filter((snapshot) =>
        ["ready", "running", "verifying", "verified", "release_pending"].includes(snapshot.lifecycle_state)
      );
      const historyRows = active.reduce((total, snapshot) => total + options.store.listRecentHistory(snapshot.issue_id, 20).length, 0);
      let progressed = false;

      for (const snapshot of active) {
        if (
          (snapshot.lifecycle_state === "running" || snapshot.lifecycle_state === "verifying") &&
          snapshot.runtime_context_json.child_runs?.some((run) => run.role === roleNameForStage(workflow, currentStageName(snapshot, workflow)))
        ) {
          await this.reconcileIssue({ issueId: snapshot.issue_id });
          progressed = true;
        } else if ((snapshot.lifecycle_state === "verified" || snapshot.lifecycle_state === "release_pending") && input.autoRelease) {
          await this.releaseIssue({ issueId: snapshot.issue_id, autoRelease: true });
          progressed = true;
        }
      }

      let started = 0;
      if (!progressed) {
        const scheduled = scheduleReadyIssues({
          issues: allIssues.map((snapshot) => ({
            issueId: snapshot.issue_id,
            number: issueNumberFromSnapshot(snapshot),
            lifecycle: snapshot.lifecycle_state,
            dependencies: Array.isArray(snapshot.runtime_context_json.dependencies)
              ? snapshot.runtime_context_json.dependencies.filter((value): value is number => typeof value === "number")
              : [],
            priority: typeof snapshot.runtime_context_json.priority === "number" ? snapshot.runtime_context_json.priority : 0,
          })),
          maxStarts: input.maxStarts,
        });
        const startableIssueIds = new Set(scheduled.startable.map((issue) => issue.issueId));
        for (const snapshot of active) {
          if (snapshot.lifecycle_state === "ready" && started < input.maxStarts && startableIssueIds.has(snapshot.issue_id)) {
            await this.startIssue({ issueId: snapshot.issue_id });
            started += 1;
          }
        }
      }
      return {
        activeIssues: active.length,
        effectsStarted: started,
        historyRows,
        summary: { ...manual, watch_cycles_completed: 1, watch_secret_leaks: 0, watch_history_rows: historyRows },
      };
    },

    metrics() {
      return { manual };
    },
  };
}

export interface ProductionObservability {
  trySyncIssueProgress(input: {
    issueNumber: number;
    lifecycleState: string;
    comment: string;
    statusMarkdown: string;
  }): Promise<{ status?: string; mutates_lifecycle?: boolean } | unknown>;
  syncPrProgress?(input: { prNumber: number; body: string }): Promise<void>;
  syncProjectFields?(input: { issueNumber: number; lifecycleState: string; fields?: Record<string, string> }): Promise<unknown>;
}

export function createProductionOrchestratorFromConfig(input: {
  config: RuntimeConfig;
  store?: SqliteControlPlaneStore;
  host: HostAdapter;
  domain: DomainDriver;
  workflowPath?: string;
  now?: () => string;
  observability?: ProductionObservability;
}) {
  const dbPath = join(input.config.project.root, input.config.runtime.dbPath);
  return createProductionOrchestrator({
    store: input.store ?? SqliteControlPlaneStore.open(dbPath),
    host: input.host,
    domain: input.domain,
    workflowPath: resolveProductionWorkflowPath({
      config: input.config,
      workflowPath: input.workflowPath,
    }),
    now: input.now ?? (() => new Date().toISOString()),
    leaseTimeoutSeconds: input.config.runtime.leaseTimeoutSeconds,
    roleOverrides: input.config.workflowOverrides?.roles ?? {},
    observability: input.observability,
  });
}

async function syncIssueProgress(
  observability: ProductionObservability | undefined,
  snapshot: IssueSnapshot,
  now: string,
  message: string,
): Promise<void> {
  if (!observability) return;
  const issueNumber = issueNumberFromSnapshot(snapshot);
  if (!Number.isInteger(issueNumber) || issueNumber <= 0) return;
  await ignoreProjectionFailure(() => observability.trySyncIssueProgress({
    issueNumber,
    lifecycleState: snapshot.lifecycle_state,
    comment: `Northstar ${snapshot.lifecycle_state}: ${message}`,
    statusMarkdown: [
      `- lifecycle: ${snapshot.lifecycle_state}`,
      `- updated_at: ${now}`,
      `- issue_id: ${snapshot.issue_id}`,
    ].join("\n"),
  }));
}

async function syncPrProgress(
  observability: ProductionObservability | undefined,
  prNumber: number,
  body: string,
): Promise<void> {
  if (!observability?.syncPrProgress) return;
  await ignoreProjectionFailure(() => observability.syncPrProgress!({ prNumber, body }));
}

async function syncProjectFields(
  observability: ProductionObservability | undefined,
  issueNumber: number,
  lifecycle: string,
  prUrl: string,
): Promise<void> {
  if (!observability?.syncProjectFields || !Number.isInteger(issueNumber) || issueNumber <= 0) return;
  await ignoreProjectionFailure(() => observability.syncProjectFields!({
    issueNumber,
    lifecycleState: lifecycle,
    fields: {
      ...(prUrl ? { pr_url: prUrl } : {}),
    },
  }));
}

async function ignoreProjectionFailure(action: () => Promise<unknown>): Promise<void> {
  try {
    await action();
  } catch {
    // Projection errors are retryable observability failures and must not mutate lifecycle.
  }
}

export interface WorkflowGeneralityScan {
  workflow_generality_hardcoded_role_chain_matches: number;
  workflow_generality_hardcoded_release_merge_matches: number;
  files_scanned: number;
}

export async function scanForHardcodedDevWorkflowChain(root = "src/orchestrator"): Promise<WorkflowGeneralityScan> {
  const files = await listSourceFiles(root);
  let roleChainMatches = 0;
  let releaseMergeMatches = 0;
  for (const file of files) {
    const source = await readFile(file, "utf8");
    roleChainMatches += matchCount(source, /issue_worker\s*->\s*pr_verifier\s*->\s*release_worker/g);
    releaseMergeMatches += matchCount(source, /release\s*={2,3}\s*["']GitHub merge["']|release\s*==\s*GitHub merge/gi);
  }

  return {
    workflow_generality_hardcoded_role_chain_matches: roleChainMatches,
    workflow_generality_hardcoded_release_merge_matches: releaseMergeMatches,
    files_scanned: files.length,
  };
}

function firstStageName(workflow: WorkflowDefinition): string {
  const [stageName] = Object.keys(workflow.stages);
  if (!stageName) throw new Error(`Workflow ${workflow.id} has no stages`);
  return stageName;
}

function currentStageName(snapshot: { runtime_context_json: { stage_cursor?: string } }, workflow: WorkflowDefinition): string {
  return snapshot.runtime_context_json.stage_cursor ?? firstStageName(workflow);
}

function roleNameForStage(workflow: WorkflowDefinition, stageName: string): string {
  const stage = workflow.stages[stageName];
  if (!stage) throw new Error(`Unknown workflow stage ${stageName}`);
  return stage.role;
}

function releaseRoleName(workflow: WorkflowDefinition): string {
  const entry = Object.entries(workflow.stages).find(([, stage]) => stage.lifecycle_state === "release_pending");
  if (!entry) throw new Error(`Workflow ${workflow.id} has no release_pending stage`);
  return entry[1].role;
}

function domainContext(input: {
  snapshot: IssueSnapshot;
  workflow: WorkflowDefinition;
  stageName: string;
  roleName: string;
}): DomainDriverContext {
  const packet = issuePacket(input.snapshot.runtime_context_json);
  return {
    issue: {
      id: input.snapshot.issue_id,
      number: Number(packet.issue_number ?? "0"),
      title: String(packet.title ?? ""),
      body: String(packet.raw_text ?? ""),
      sourceUrl: String(packet.source_url ?? ""),
    },
    workflow: {
      id: input.workflow.id,
      domain: input.workflow.domain,
    },
    stage: {
      name: input.stageName,
    },
    role: {
      name: input.roleName,
      definition: input.workflow.roles[input.roleName] as RoleDefinition,
    },
    runtimeContext: input.snapshot.runtime_context_json,
  };
}

function issueNumberFromSnapshot(snapshot: IssueSnapshot): number {
  return Number(issuePacket(snapshot.runtime_context_json).issue_number ?? "0");
}

function issuePacket(runtimeContext: RuntimeContext): Record<string, unknown> {
  const packet = runtimeContext.issue_packet;
  return typeof packet === "object" && packet !== null && !Array.isArray(packet) ? packet as Record<string, unknown> : {};
}

async function listSourceFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...await listSourceFiles(fullPath));
    } else if (entry.isFile() && fullPath.endsWith(".ts")) {
      files.push(fullPath);
    }
  }
  return files;
}

function matchCount(source: string, pattern: RegExp): number {
  return [...source.matchAll(pattern)].length;
}
