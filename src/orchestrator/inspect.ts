import { projectStatusForLifecycle } from "../adapters/github/project-v2.ts";
import { redactSecrets } from "../runtime/redaction.ts";
import type { HistoryEntry, IssueSnapshot } from "../types/control-plane.ts";
import type { ManagedAgentRun, ManagedStageSession, ManagedTask } from "../types/managed-agent.ts";
import type {
  NorthstarManagedBarrierReadModel,
  NorthstarManagedExecutionReadModel,
  NorthstarManagedFeedbackReadModel,
  NorthstarManagedHostSessionReadModel,
  NorthstarManagedHostSessionStatus,
  NorthstarManagedLifecycleReadModel,
  NorthstarManagedProjectionReadModel,
  NorthstarManagedStageSessionReadModel,
  NorthstarManagedTaskReadModel,
} from "../operator-dashboard/models.ts";

export interface OrchestratorInspectModel {
  issue_id: string;
  lifecycle_state: string;
  project_lifecycle: string | null;
  project_status: string | null;
  dependencies: unknown;
  owner_lease: unknown;
  root_sessions: string[];
  child_runs: unknown[];
  pr: unknown;
  pr_url: string | null;
  merge_sha: string | null;
  current_stage: string | null;
  last_heartbeat: string | null;
  cleanup_backlog: number;
  retryable_effects: HistoryEntry[];
  recovery_suggestion: string;
  next_action: string;
  managed_lifecycle: NorthstarManagedLifecycleReadModel;
  managed_stage: NorthstarManagedStageSessionReadModel | null;
  managed_stage_sessions: NorthstarManagedStageSessionReadModel[];
  managed_tasks: NorthstarManagedTaskReadModel[];
  managed_host_sessions: NorthstarManagedHostSessionReadModel[];
  managed_executions: NorthstarManagedExecutionReadModel[];
  managed_barrier: NorthstarManagedBarrierReadModel | null;
  managed_projections: NorthstarManagedProjectionReadModel[];
  managed_feedback: NorthstarManagedFeedbackReadModel | null;
  managed_next_action: string;
  fields_present: number;
}

export function inspectIssueSnapshot(snapshot: IssueSnapshot, history: HistoryEntry[]): OrchestratorInspectModel {
  const runtime = snapshot.runtime_context_json;
  const terminal = isTerminal(snapshot.lifecycle_state);
  const childRuns = (terminal
    ? terminalChildRuns(snapshot.runtime_context_json.child_runs ?? [], snapshot.lifecycle_state)
    : snapshot.runtime_context_json.child_runs ?? []).slice(-maxManagedRuns);
  const retryableEffects = history
    .filter((row) => row.event_type === "effect_failed_retryable")
    .map(safeHistoryEntry)
    .slice(-maxManagedProjections);
  const project = objectValue(runtime.project);
  const pr = objectValue(runtime.pr);
  const release = objectValue(runtime.release);
  const ownerLease = terminal ? null : objectValue(runtime.owner_lease);
  const cleanup = objectValue(runtime.cleanup);
  const projectStatus = projectStatusForLifecycle(snapshot.lifecycle_state);
  const managed = managedReadModels(snapshot);
  const model = {
    issue_id: snapshot.issue_id,
    lifecycle_state: snapshot.lifecycle_state,
    project_lifecycle: stringValue(project?.lifecycle ?? snapshot.lifecycle_state),
    project_status: stringValue(project?.status ?? projectStatus.status),
    dependencies: safeReadModelValue(redactSecrets(runtime.dependencies ?? []), 3),
    owner_lease: terminal ? null : safeReadModelValue(redactSecrets(runtime.owner_lease ?? null), 3),
    root_sessions: [
      ...childRuns.map((run) => run.root_session_id),
      ...Object.values(runtime.stage_sessions ?? {}).map((session) => session.root_session_id),
    ].filter((value, index, values) => values.indexOf(value) === index).slice(-maxManagedHostSessions),
    child_runs: childRuns.map((run) => safeReadModelValue(redactSecrets(run), 3)),
    pr: safeReadModelValue(redactSecrets(runtime.pr ?? null), 3),
    pr_url: stringValue(pr?.url ?? pr?.pr_url ?? pr?.html_url ?? pr?.prUrl),
    merge_sha: stringValue(pr?.merge_sha ?? pr?.mergeSha ?? release?.merge_sha ?? release?.mergeSha),
    current_stage: terminal ? snapshot.lifecycle_state : stringValue(runtime.current_stage ?? runtime.stage_cursor),
    last_heartbeat: stringValue(ownerLease?.last_heartbeat_at ?? ownerLease?.lastHeartbeatAt),
    cleanup_backlog: numberValue(cleanup?.backlog),
    retryable_effects: retryableEffects,
    recovery_suggestion: recoverySuggestion(retryableEffects, snapshot.lifecycle_state),
    next_action: nextAction(snapshot.lifecycle_state),
    ...managed,
    fields_present: 0,
  };
  return { ...model, fields_present: countPresentFields(model) };
}

const maxManagedStageSessions = 50;
const maxManagedTasks = 100;
const maxManagedRuns = 100;
const maxManagedHostSessions = 200;
const maxManagedProjections = 100;
const maxManagedStrings = 50;

function managedReadModels(snapshot: IssueSnapshot): Pick<OrchestratorInspectModel,
  | "managed_lifecycle"
  | "managed_stage"
  | "managed_stage_sessions"
  | "managed_tasks"
  | "managed_host_sessions"
  | "managed_executions"
  | "managed_barrier"
  | "managed_projections"
  | "managed_feedback"
  | "managed_next_action"
> {
  const runtime = snapshot.runtime_context_json;
  const stages = Object.values(runtime.stage_sessions ?? {})
    .sort((left, right) => left.stage.localeCompare(right.stage))
    .slice(0, maxManagedStageSessions);
  const tasks = Object.values(runtime.managed_tasks ?? {})
    .sort((left, right) => left.task_id.localeCompare(right.task_id))
    .slice(0, maxManagedTasks);
  const runs = Object.values(runtime.agent_runs ?? {})
    .sort((left, right) => left.run_id.localeCompare(right.run_id))
    .slice(0, maxManagedRuns);
  const stageModels = stages.map(stageSessionReadModel);
  const currentStage = stringValue(runtime.current_stage ?? runtime.stage_cursor);
  const currentStageSession = stageModels.find((stage) => stage.stage === currentStage) ?? null;
  const taskModels = tasks.map((task) => taskReadModel(task, runs));
  const executionModels = runs.map(executionReadModel);
  const hostSessions = [
    ...stages.map(rootHostSessionReadModel),
    ...runs.map(childHostSessionReadModel),
  ].slice(0, maxManagedHostSessions);
  const barrier = currentStageSession
    ? barrierReadModel(currentStageSession, tasks, runs)
    : null;
  const feedback = feedbackReadModel(runtime.managed_correction_feedback);

  return {
    managed_lifecycle: {
      lifecycle_state: snapshot.lifecycle_state,
      current_stage: isTerminal(snapshot.lifecycle_state) ? snapshot.lifecycle_state : currentStage,
      current_session_id: snapshot.current_session_id ?? null,
      owner_lease: isTerminal(snapshot.lifecycle_state) ? null : ownerLeaseReadModel(runtime.owner_lease),
    },
    managed_stage: currentStageSession,
    managed_stage_sessions: stageModels,
    managed_tasks: taskModels,
    managed_host_sessions: hostSessions,
    managed_executions: executionModels,
    managed_barrier: barrier,
    managed_projections: projectionReadModels(runtime.projection_sync),
    managed_feedback: feedback,
    managed_next_action: managedNextAction(snapshot, currentStageSession, tasks, runs, feedback),
  };
}

function stageSessionReadModel(session: ManagedStageSession): NorthstarManagedStageSessionReadModel {
  const rootSessionStatus = rootSessionStatusFor(session);
  return {
    stage_session_id: safeString(session.stage_session_id, 200) ?? "",
    stage: safeString(session.stage, 120) ?? "",
    role_name: safeString(session.role_name, 120) ?? "",
    status: safeString(session.status, 80) ?? "",
    root_session_id: safeString(session.root_session_id, 200) ?? "",
    root_session_file: safeString(session.root_session_file, 500),
    root_generation: positiveInteger(session.generation),
    root_session_status: rootSessionStatus,
    resumable: rootSessionStatus === "resumable",
    decision_round: nonNegativeInteger(session.decision_round),
    correction_round: nonNegativeInteger(session.correction_round),
    verification_round: optionalNonNegativeInteger(session.verification_round),
    task_ids: boundedStringArray(session.task_ids, 200, maxManagedStrings),
    barrier_blockers: boundedStringArray(session.barrier_blockers, 240, maxManagedStrings),
    resume_requested: session.resume_requested === true,
    replaced_session_id: safeString(session.replaced_session_id, 200),
    replacement_reason: safeString(session.replacement_reason, 200),
    root_assessment_status: assessmentStatusForStage(session),
  };
}

function taskReadModel(task: ManagedTask, runs: ManagedAgentRun[]): NorthstarManagedTaskReadModel {
  const taskRuns = runs
    .filter((run) => run.task_id === task.task_id)
    .sort((left, right) => right.attempt - left.attempt || right.run_id.localeCompare(left.run_id));
  return {
    task_id: safeString(task.task_id, 200) ?? "",
    stage_session_id: safeString(task.stage_session_id, 200) ?? "",
    stage: safeString(task.stage, 120) ?? "",
    title: safeString(task.title, 240) ?? "",
    profile: safeString(task.profile, 120) ?? "",
    required: task.required === true,
    depends_on: boundedStringArray(task.depends_on, 200, maxManagedStrings),
    read_scope: boundedStringArray(task.read_scope, 240, maxManagedStrings),
    write_scope: boundedStringArray(task.write_scope, 240, maxManagedStrings),
    workspace_mode: safeString(task.workspace_mode, 80) ?? "",
    status: safeString(task.status, 80) ?? "",
    acceptance_status: acceptanceStatusForTask(task.status),
    current_run_id: taskRuns[0]?.run_id ?? null,
    accepted_result_artifact_id: safeString(task.accepted_result_artifact_id, 200),
    max_attempts: positiveInteger(task.max_attempts),
    max_correction_rounds: nonNegativeInteger(task.max_correction_rounds),
  };
}

function rootHostSessionReadModel(session: ManagedStageSession): NorthstarManagedHostSessionReadModel {
  const status = rootSessionStatusFor(session);
  return {
    kind: "root",
    host: "pi",
    session_id: safeString(session.root_session_id, 200) ?? "",
    session_file: safeString(session.root_session_file, 500),
    stage_session_id: safeString(session.stage_session_id, 200) ?? "",
    root_session_id: safeString(session.root_session_id, 200) ?? "",
    run_id: null,
    task_id: null,
    host_session_status: status,
    resumable: status === "resumable",
    generation: positiveInteger(session.generation),
    replaced_session_id: safeString(session.replaced_session_id, 200),
    replacement_reason: safeString(session.replacement_reason, 200),
  };
}

function childHostSessionReadModel(run: ManagedAgentRun): NorthstarManagedHostSessionReadModel {
  const status: NorthstarManagedHostSessionStatus = run.status === "lost" ? "unknown" : "resumable";
  return {
    kind: "child",
    host: run.capability_report?.host === "pi" ? "pi" : null,
    session_id: safeString(run.session_id, 200) ?? "",
    session_file: safeString(run.session_file, 500),
    stage_session_id: safeString(run.stage_session_id, 200) ?? "",
    root_session_id: safeString(run.parent_run_id, 200) ?? "",
    run_id: safeString(run.run_id, 200) ?? "",
    task_id: safeString(run.task_id, 200) ?? "",
    host_session_status: status,
    resumable: status === "resumable",
    generation: null,
    replaced_session_id: null,
    replacement_reason: null,
  };
}

function executionReadModel(run: ManagedAgentRun): NorthstarManagedExecutionReadModel {
  const telemetry = run.telemetry;
  const capability = run.capability_report;
  return {
    run_id: safeString(run.run_id, 200) ?? "",
    task_id: safeString(run.task_id, 200) ?? "",
    stage_session_id: safeString(run.stage_session_id, 200) ?? "",
    profile: safeString(run.profile, 120) ?? "",
    execution_status: safeString(run.status, 80) ?? "",
    attempt: positiveInteger(run.attempt),
    correction_round: nonNegativeInteger(run.correction_round),
    started_at: safeString(run.started_at, 80),
    last_observed_at: safeString(run.last_observed_at, 80),
    ended_at: safeString(run.ended_at, 80),
    terminal_reason: safeString(run.terminal_reason, 240),
    result_artifact_id: safeString(run.result_artifact_id, 200),
    superseded_result_artifact_ids: boundedStringArray(run.superseded_result_artifact_ids, 200, maxManagedStrings),
    capability_report: capability
      ? {
          host: "pi",
          capabilities: boundedStringArray(capability.capabilities, 120, maxManagedStrings),
          observed_at: safeString(capability.observed_at, 80),
        }
      : null,
    telemetry: {
      duration_ms: nonNegativeNumber(telemetry?.duration_ms) ?? durationFromRun(run),
      error_count: nonNegativeInteger(telemetry?.error_count),
      token_usage: {
        input: nonNegativeNumber(telemetry?.token_usage?.input) ?? 0,
        output: nonNegativeNumber(telemetry?.token_usage?.output) ?? 0,
        cache_read: nonNegativeNumber(telemetry?.token_usage?.cache_read) ?? 0,
        cache_write: nonNegativeNumber(telemetry?.token_usage?.cache_write) ?? 0,
        total: nonNegativeNumber(telemetry?.token_usage?.total) ?? 0,
      },
      cost: {
        estimated_usd: nonNegativeNumber(telemetry?.cost?.estimated_usd) ?? 0,
        known: telemetry?.cost?.known === true,
      },
    },
  };
}

function barrierReadModel(session: NorthstarManagedStageSessionReadModel, tasks: ManagedTask[], runs: ManagedAgentRun[]): NorthstarManagedBarrierReadModel {
  const sessionTasks = tasks.filter((task) => task.stage_session_id === session.stage_session_id);
  const sessionRuns = runs.filter((run) => run.stage_session_id === session.stage_session_id);
  const activeRunIds = sessionRuns
    .filter((run) => run.status === "queued" || run.status === "running" || run.status === "cancelling")
    .map((run) => run.run_id)
    .slice(0, maxManagedStrings);
  const pendingTaskIds = sessionTasks
    .filter((task) => !["accepted", "blocked", "failed", "cancelled"].includes(task.status))
    .map((task) => task.task_id)
    .slice(0, maxManagedStrings);
  return {
    stage_session_id: session.stage_session_id,
    status: session.barrier_blockers.length > 0 ? "blocked" : "clear",
    blockers: session.barrier_blockers,
    active_run_ids: boundedStringArray(activeRunIds, 200, maxManagedStrings),
    pending_task_ids: boundedStringArray(pendingTaskIds, 200, maxManagedStrings),
    assessment_status: session.root_assessment_status,
  };
}

function projectionReadModels(value: unknown): NorthstarManagedProjectionReadModel[] {
  if (!Array.isArray(value)) return [];
  return value.slice(-maxManagedProjections).flatMap((item) => {
    const row = objectValue(item);
    if (!row) return [];
    const target = safeString(row.projection_target ?? row.target ?? row.effect_type, 160);
    const status = safeString(row.status, 80);
    if (!target || !status) return [];
    return [{
      target,
      status,
      attempt: optionalNonNegativeInteger(row.attempt),
      next_retry_at: safeString(row.next_retry_at, 80),
      last_error: safeString(row.last_error, 300),
    }];
  });
}

function feedbackReadModel(value: unknown): NorthstarManagedFeedbackReadModel | null {
  const record = objectValue(value);
  if (!record) return null;
  const feedback = safeString(record.feedback, 500);
  const evidenceRefs = boundedStringArray(record.evidence_refs, 200, maxManagedStrings);
  const result = {
    failure_owner: safeString(record.failure_owner, 120),
    feedback,
    evidence_refs: evidenceRefs,
    verification_stage_session_id: safeString(record.verification_stage_session_id, 200),
    verification_round: optionalNonNegativeInteger(record.verification_round),
  } satisfies NorthstarManagedFeedbackReadModel;
  return result.feedback || result.evidence_refs.length > 0 || result.failure_owner ? result : null;
}

function managedNextAction(
  snapshot: IssueSnapshot,
  stage: NorthstarManagedStageSessionReadModel | null,
  tasks: ManagedTask[],
  runs: ManagedAgentRun[],
  feedback: NorthstarManagedFeedbackReadModel | null,
): string {
  if (isTerminal(snapshot.lifecycle_state)) return "none";
  if (!stage) return "create_managed_root";
  if ((stage.status === "suspended" || stage.status === "lost") && stage.resume_requested) {
    if (stage.root_session_status === "resumable") return "resume_managed_root";
    if (stage.root_session_status === "missing" || stage.root_session_status === "corrupt") return "replace_managed_root";
    return "inspect_managed_tree";
  }
  const pending = objectValue(snapshot.runtime_context_json.managed_pending_corrections);
  const pendingRun = runs.find((run) => objectValue(pending?.[run.run_id]));
  if (pendingRun) {
    const action = objectValue(pending?.[pendingRun.run_id]);
    return action?.mode === "replace" ? "replace_managed_child" : "resume_managed_child";
  }
  if (feedback && stage.resume_requested) return "resume_managed_correction";
  if (stage.barrier_blockers.length > 0 || tasks.some((task) => task.stage_session_id === stage.stage_session_id && task.status === "rejected")) {
    return "reconcile_managed_stage";
  }
  if (stage.status === "waiting_children" || stage.status === "assessing" || runs.some((run) => run.status === "queued" || run.status === "running")) {
    return "reconcile_managed_stage";
  }
  return nextAction(snapshot.lifecycle_state);
}

function rootSessionStatusFor(session: ManagedStageSession): NorthstarManagedRootSessionStatus {
  if (session.root_session_status === "resumable" || session.root_session_status === "missing" || session.root_session_status === "corrupt" || session.root_session_status === "unknown") {
    return session.root_session_status;
  }
  return session.status === "planned" ? "unknown" : "resumable";
}

function assessmentStatusForStage(session: ManagedStageSession): string | null {
  if (session.status === "assessing") return "assessing";
  if (session.status === "waiting_children") return "waiting_children";
  if (session.status === "completed") return "completed";
  return null;
}

function ownerLeaseReadModel(value: unknown): NorthstarManagedLifecycleReadModel["owner_lease"] {
  const lease = objectValue(value);
  if (!lease) return null;
  const leaseId = safeString(lease.lease_id, 200);
  const rootSessionId = safeString(lease.root_session_id, 200);
  const role = safeString(lease.role, 120);
  if (!leaseId || !rootSessionId || !role) return null;
  return {
    lease_id: leaseId,
    root_session_id: rootSessionId,
    role,
    generation: positiveInteger(lease.generation),
    heartbeat_seq: nonNegativeInteger(lease.heartbeat_seq),
    last_heartbeat_at: safeString(lease.last_heartbeat_at, 80),
    expires_at: safeString(lease.expires_at, 80),
  };
}

function acceptanceStatusForTask(status: string): NorthstarManagedTaskAcceptanceStatus {
  if (status === "accepted") return "accepted";
  if (status === "result_received") return "received";
  if (status === "rejected") return "rejected";
  if (status === "blocked" || status === "failed" || status === "cancelled" || status === "lost") return "blocked";
  return "pending";
}

function durationFromRun(run: ManagedAgentRun): number {
  const started = Date.parse(run.started_at ?? "");
  const ended = Date.parse(run.ended_at ?? run.last_observed_at ?? "");
  return Number.isFinite(started) && Number.isFinite(ended) && ended >= started ? ended - started : 0;
}

function safeHistoryEntry(entry: HistoryEntry): HistoryEntry {
  return {
    id: entry.id,
    sequence: entry.sequence,
    event_type: safeString(entry.event_type, 120) ?? "event",
    created_at: safeString(entry.created_at, 80) ?? undefined,
    payload: safeReadModelValue(redactSecrets(entry.payload), 4) as Record<string, unknown>,
  };
}

function safeReadModelValue(value: unknown, depth: number): unknown {
  if (depth <= 0) return "[bounded]";
  if (value === null || value === undefined || typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "string") return value.length > 500 ? `${value.slice(0, 500)}...[truncated]` : value;
  if (Array.isArray(value)) return value.slice(0, maxManagedStrings).map((item) => safeReadModelValue(item, depth - 1));
  if (typeof value !== "object") return String(value);
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).slice(0, maxManagedStrings).map(([key, nested]) => [
    key,
    forbiddenReadModelKey(key) ? "[REDACTED]" : safeReadModelValue(nested, depth - 1),
  ]));
}

function forbiddenReadModelKey(key: string): boolean {
  if (/evidence[_-]?refs?$/i.test(key)) return false;
  return /prompt|transcript|session[_-]?jsonl|model[_-]?messages|raw[_-]?(?:evidence|log|output|response)|evidence|^messages$/i.test(key);
}

function boundedStringArray(value: unknown, maxLength: number, maxItems: number): string[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, maxItems).map((item) => safeString(item, maxLength)).filter((item): item is string => item !== null);
}

function safeString(value: unknown, maxLength: number): string | null {
  if (value === undefined || value === null || value === "") return null;
  const string = String(value);
  return string.length > maxLength ? `${string.slice(0, maxLength)}...[truncated]` : string;
}

function positiveInteger(value: unknown): number {
  const number = nonNegativeInteger(value);
  return number > 0 ? number : 1;
}

function nonNegativeInteger(value: unknown): number {
  const number = Number(value ?? 0);
  return Number.isInteger(number) && number >= 0 ? number : 0;
}

function nonNegativeNumber(value: unknown): number | undefined {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : undefined;
}

function optionalNonNegativeInteger(value: unknown): number | null {
  return value === undefined || value === null ? null : nonNegativeInteger(value);
}

function isTerminal(state: string): boolean {
  return state === "completed" || state === "cancelled" || state === "failed" || state === "quarantined";
}

function terminalChildRuns(childRuns: NonNullable<IssueSnapshot["runtime_context_json"]["child_runs"]>, state: string) {
  const terminalStatus = state === "completed" ? "succeeded" : state === "quarantined" || state === "cancelled" ? "blocked" : "failed";
  return childRuns.map((run) =>
    run.status === "running" || run.status === "queued"
      ? { ...run, status: terminalStatus }
      : run
  );
}

function nextAction(state: string): string {
  if (state === "ready") return "start";
  if (state === "running" || state === "verifying") return "reconcile";
  if (state === "verified") return "release";
  if (state === "quarantined") return "operator_resume_or_repair_runtime";
  if (state === "completed" || state === "cancelled") return "none";
  return "inspect_history";
}

function recoverySuggestion(retryableEffects: HistoryEntry[], state: string): string {
  if (retryableEffects.length > 0) {
    return "Inspect retryable effect history and retry the failed projection or effect after the next retry window.";
  }
  if (state === "quarantined") {
    return "Issue is quarantined. Choose operator action: northstar repair-runtime --issue <N>, northstar resume --issue <N> --to ready --reason <text>, or northstar resume --issue <N> --to running --reason <text>.";
  }
  return "No retryable effects found; inspect lifecycle history for the next operator action.";
}

function objectValue(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function stringValue(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  return String(value);
}

function numberValue(value: unknown): number {
  const number = typeof value === "number" ? value : Number(value ?? 0);
  return Number.isFinite(number) ? number : 0;
}

function countPresentFields(model: Omit<OrchestratorInspectModel, "fields_present"> & { fields_present: number }): number {
  return Object.entries(model).filter(([key, value]) => {
    if (key === "fields_present") return false;
    if (Array.isArray(value)) return value.length > 0;
    return value !== null && value !== undefined && value !== "";
  }).length;
}
