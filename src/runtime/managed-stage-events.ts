import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";
import type { IssueSnapshot } from "../types/control-plane.ts";
import {
  managedHostCapabilityNames,
  type ManagedAgentRun,
  type ManagedCapabilitySnapshot,
  type ManagedRunTelemetry,
  type ManagedStageSession,
  type ManagedTask,
  type RootCorrectionAction,
  type RootDecision,
  type TaskResult,
} from "../types/managed-agent.ts";
import type { WorkflowDefinition } from "../types/workflow.ts";
import { validateArtifactPayload } from "./artifacts.ts";
import { readyManagedTaskIds, validateManagedTaskDag, validateParallelWriteScopes } from "./managed-stage-policy.ts";
import { redactSecrets } from "./redaction.ts";

export type ManagedStageRuntimeEvent =
  | {
      type: "managed_stage_root_created";
      stage: string;
      stage_session_id: string;
      root_session_id: string;
      root_generation: number;
      session_file: string;
      workflow_id: string;
      workflow_version: string;
      workflow_digest: string;
      root_role_digest: string;
      at: string;
    }
  | { type: "managed_stage_root_resumed"; stage_session_id: string; root_session_id: string; root_generation: number; at: string }
  | { type: "managed_stage_root_suspended"; stage_session_id: string; root_session_id: string; root_generation: number; root_session_status: "resumable" | "missing" | "corrupt" | "unknown"; at: string }
  | {
      type: "managed_stage_root_replaced";
      stage_session_id: string;
      root_session_id: string;
      root_generation: number;
      replacement_root_session_id: string;
      replacement_session_file: string;
      replacement_root_generation: number;
      reason: string;
      at: string;
    }
  | {
      type: "managed_root_decision";
      stage_session_id: string;
      root_session_id: string;
      root_generation: number;
      workflow_digest: string;
      root_role_digest: string;
      profile_digests: Record<string, string>;
      task_workspace_path: string;
      decision: RootDecision;
      at: string;
    }
  | { type: "managed_task_ready"; task_id: string; at: string }
  | {
      type: "managed_child_spawned";
      task_id: string;
      run_id: string;
      replaces_run_id?: string;
      parent_run_id: string;
      session_id: string;
      session_file: string;
      workflow_digest: string;
      profile_digest: string;
      at: string;
    }
  | {
      type: "managed_child_observed";
      run_id: string;
      status: "queued" | "running" | "cancelling";
      telemetry?: ManagedRunTelemetry;
      capability_report?: ManagedCapabilitySnapshot;
      at: string;
    }
  | { type: "managed_child_result"; run_id: string; task_id: string; artifact_id: string; result: TaskResult; telemetry?: ManagedRunTelemetry; at: string }
  | { type: "managed_task_result_accepted"; stage_session_id: string; run_id: string; task_id: string; artifact_id: string; at: string }
  | { type: "managed_root_assessed"; stage_session_id: string; root_session_id: string; root_generation: number; assessment_id: string; at: string }
  | { type: "managed_root_corrected"; stage_session_id: string; root_session_id: string; root_generation: number; actions: RootCorrectionAction[]; at: string }
  | { type: "managed_stage_barrier"; stage_session_id: string; root_session_id: string; root_generation: number; blockers: string[]; at: string }
  | { type: "managed_stage_cancel_requested"; stage_session_id: string; root_session_id: string; root_generation: number; at: string }
  | { type: "managed_stage_cancelled"; stage_session_id: string; root_session_id: string; root_generation: number; task_id?: string; run_id?: string; at: string }
  | { type: "managed_stage_completed"; stage_session_id: string; root_session_id: string; root_generation: number; transition: "advance" | "retry" | "return" | "block" | "fail"; at: string }
  | { type: "managed_stage_reconciled"; stage_session_id: string; root_session_id: string; root_generation: number; root_session_status: "resumable" | "missing" | "corrupt" | "unknown"; at: string };

export interface ManagedStageEventContext {
  snapshot: IssueSnapshot;
  workflow: WorkflowDefinition;
  managedChildTimeoutSeconds?: number;
  appendHistory: (eventType: string, payload: Record<string, unknown>) => void;
  addMessage: (code: string, message: string) => void;
}

const activeRootStatuses: readonly ManagedStageSession["status"][] = ["running_root_turn", "waiting_children", "assessing"];
const cancellableRootStatuses: readonly ManagedStageSession["status"][] = activeRootStatuses;
const recoverableRootStatuses: readonly ManagedStageSession["status"][] = [...activeRootStatuses, "suspended", "lost"];
const reconcilableRootStatuses: readonly ManagedStageSession["status"][] = [...recoverableRootStatuses, "blocked", "failed"];

export function applyManagedStageEvent(context: ManagedStageEventContext, event: ManagedStageRuntimeEvent): void {
  const normalizedEvent = normalizeManagedEvent(event);
  if (!normalizedEvent) {
    reject(context, "managed_stage_invalid_durable_fields", "Managed event contains unsafe durable fields.");
    return;
  }
  event = normalizedEvent;
  switch (event.type) {
    case "managed_stage_root_created":
      createRoot(context, event);
      return;
    case "managed_stage_root_resumed":
      updateRoot(context, event.stage_session_id, event, ["suspended"], (session) => {
        session.status = "running_root_turn";
        session.resume_requested = false;
        context.snapshot.current_session_id = session.root_session_id;
      }, undefined, (session) => session.status === "running_root_turn" && session.resume_requested === false, false);
      return;
    case "managed_stage_root_suspended":
      updateRoot(context, event.stage_session_id, event, activeRootStatuses, (session) => {
        session.status = "suspended";
        session.root_session_status = event.root_session_status;
        delete context.snapshot.current_session_id;
        delete context.snapshot.runtime_context_json.owner_lease;
      }, undefined, (session) => session.status === "suspended" && session.root_session_status === event.root_session_status, false);
      return;
    case "managed_stage_root_replaced":
      {
        const reason = normalizeDurableCode(event.reason);
        if (!reason) {
          reject(context, "managed_stage_invalid_durable_fields", "Managed replacement contains unsafe durable fields.");
          return;
        }
        const eventFingerprint = fingerprintMutableEvent(event.type, event);
        if (isExactRootReplacement(context, event, reason, eventFingerprint)) return;
        updateRoot(context, event.stage_session_id, event, recoverableRootStatuses, (session) => {
        if (!positiveGeneration(event.replacement_root_generation) || event.replacement_root_generation !== session.generation + 1) {
          return "managed_stage_identity_mismatch";
        }
        session.replaced_session_id = session.root_session_id;
        session.root_session_id = event.replacement_root_session_id;
        session.root_session_file = event.replacement_session_file;
        session.replacement_reason = reason;
        session.status = "running_root_turn";
        session.generation = event.replacement_root_generation;
        context.snapshot.current_session_id = event.replacement_root_session_id;
        }, rootHistoryPayload(event, { reason }), undefined, false);
      }
      return;
    case "managed_root_decision":
      recordRootDecision(context, event);
      return;
    case "managed_task_ready":
      markTaskReady(context, event);
      return;
    case "managed_child_spawned":
      spawnChild(context, event);
      return;
    case "managed_child_observed":
      observeChild(context, event);
      return;
    case "managed_child_result":
      recordChildResult(context, event);
      return;
    case "managed_task_result_accepted":
      acceptTaskResult(context, event);
      return;
    case "managed_root_assessed":
      {
        const assessmentId = normalizeDurableCode(event.assessment_id);
        if (!assessmentId) {
          reject(context, "managed_stage_invalid_durable_fields", "Managed assessment contains unsafe durable fields.");
          return;
        }
        updateRoot(context, event.stage_session_id, event, activeRootStatuses, (session) => {
          if (session.status === "assessing" && session.last_assessment_id !== undefined) return "managed_stage_invalid_durable_fields";
          session.last_assessment_id = assessmentId;
          session.status = "assessing";
        }, rootHistoryPayload(event, { assessment_id: assessmentId }), (session) => session.status === "assessing" && session.last_assessment_id === assessmentId);
      }
      return;
    case "managed_root_corrected":
      {
        let correctionFingerprint: string;
        try {
          correctionFingerprint = fingerprintCorrection(event.actions);
        } catch {
          reject(context, "managed_stage_invalid_correction", "Managed correction is not canonicalizable.");
          return;
        }
        updateRoot(context, event.stage_session_id, event, activeRootStatuses, (session) => {
        if (event.actions.length === 0 || event.actions.length > 100) return "managed_stage_invalid_correction";
        if (session.status === "waiting_children" && session.correction_fingerprint !== undefined) return "managed_stage_invalid_correction";
        for (const action of event.actions) {
          const task = context.snapshot.runtime_context_json.managed_tasks?.[action.task_id];
          const run = context.snapshot.runtime_context_json.agent_runs?.[action.target_run_id];
          if (!task || !run || task.stage_session_id !== session.stage_session_id || run.stage_session_id !== session.stage_session_id || run.task_id !== task.task_id) {
            return "managed_stage_identity_mismatch";
          }
          if (!isActiveChildRun(run.status) && run.status !== "succeeded" && run.status !== "failed" && run.status !== "blocked" && run.status !== "lost") return "managed_stage_invalid_child_state";
        }
        session.correction_round += 1;
        session.correction_fingerprint = correctionFingerprint;
        session.status = "waiting_children";
        const pendingCorrections = recordValue(context.snapshot.runtime_context_json.managed_pending_corrections);
        for (const action of event.actions) {
          const task = context.snapshot.runtime_context_json.managed_tasks?.[action.task_id];
          const run = context.snapshot.runtime_context_json.agent_runs?.[action.target_run_id];
          if (!task || !run) continue;
          run.correction_round = session.correction_round;
          if (action.mode === "resume") {
            task.status = "queued";
            run.status = "queued";
            run.attempt += 1;
            if (run.result_artifact_id) {
              run.superseded_result_artifact_ids = [
                ...(run.superseded_result_artifact_ids ?? []),
                run.result_artifact_id,
              ].slice(-32);
            }
            delete run.result_artifact_id;
            delete run.result_fingerprint;
            delete run.ended_at;
          } else {
            task.status = "ready";
            run.status = "lost";
            run.terminal_reason = "managed_correction_replace";
          }
          pendingCorrections[run.run_id] = structuredClone(action) as unknown as Record<string, unknown>;
        }
        context.snapshot.runtime_context_json.managed_pending_corrections = pendingCorrections;
        }, rootHistoryPayload(event, { correction_fingerprint: correctionFingerprint }), (session) => session.status === "waiting_children" && session.correction_fingerprint === correctionFingerprint);
      }
      return;
    case "managed_stage_barrier":
      {
        const blockers = normalizeDurableCodes(event.blockers);
        if (!blockers) {
          reject(context, "managed_stage_invalid_durable_fields", "Managed barrier contains unsafe durable fields.");
          return;
        }
        updateRoot(context, event.stage_session_id, event, activeRootStatuses, (session) => {
          const status = blockers.length === 0 ? "assessing" : "waiting_children";
          session.barrier_blockers = blockers;
          session.status = status;
        }, rootHistoryPayload(event, { blockers }), (session) => arraysEqual(session.barrier_blockers, blockers) && session.status === (blockers.length === 0 ? "assessing" : "waiting_children"));
      }
      return;
    case "managed_stage_cancel_requested":
      requestManagedStageCancellation(context, event);
      return;
    case "managed_stage_cancelled":
      cancelManagedStage(context, event);
      return;
    case "managed_stage_completed":
      completeManagedStage(context, event);
      return;
    case "managed_stage_reconciled":
      updateRoot(context, event.stage_session_id, event, reconcilableRootStatuses, (session) => {
        session.root_session_status = event.root_session_status;
        if (event.root_session_status === "missing" || event.root_session_status === "corrupt") session.status = "lost";
      }, undefined, (session) => session.root_session_status === event.root_session_status && (event.root_session_status !== "missing" && event.root_session_status !== "corrupt" || session.status === "lost"), false);
  }
}

function requestManagedStageCancellation(
  context: ManagedStageEventContext,
  event: Extract<ManagedStageRuntimeEvent, { type: "managed_stage_cancel_requested" }>,
): void {
  const session = sessionForId(context, event.stage_session_id);
  if (!session || !matchesActiveRoot(context, session, event)) {
    reject(context, "managed_stage_identity_mismatch", "Managed cancellation request does not belong to the stage session.");
    return;
  }
  if (session.status === "cancelling") return;
  if (!hasRootStatus(session, cancellableRootStatuses)) {
    reject(context, "managed_stage_invalid_child_state", "Managed stage cannot begin cancellation from its current state.");
    return;
  }
  session.status = "cancelling";
  const cancellations = recordValue(context.snapshot.runtime_context_json.managed_stage_cancellations);
  context.snapshot.runtime_context_json.managed_stage_cancellations = {
    ...cancellations,
    [session.stage_session_id]: { status: "requested", at: event.at },
  };
  for (const run of Object.values(context.snapshot.runtime_context_json.agent_runs ?? {})) {
    if (run.stage_session_id === session.stage_session_id && isActiveChildRun(run.status)) run.status = "cancelling";
  }
  context.appendHistory(event.type, rootHistoryPayload(event));
}

function createRoot(context: ManagedStageEventContext, event: Extract<ManagedStageRuntimeEvent, { type: "managed_stage_root_created" }>): void {
  const stage = context.workflow.stages[event.stage];
  const role = stage && context.workflow.roles[stage.role];
  const currentStage = context.snapshot.runtime_context_json.stage_cursor;
  if (!stage || !role || role.run_mode !== "managed_root" || (currentStage !== undefined && currentStage !== event.stage) || !matchesIssue(context.snapshot, event.stage_session_id, event.stage, event.root_generation) || !positiveGeneration(event.root_generation)) {
    reject(context, "managed_stage_identity_mismatch", "Managed root does not belong to this issue stage.");
    return;
  }
  if (event.workflow_id !== context.workflow.id || event.workflow_version !== context.workflow.version || !digest(event.workflow_digest) || !digest(event.root_role_digest)) {
    reject(context, "managed_stage_revision_mismatch", "Managed root revision digests do not match the workflow boundary.");
    return;
  }
  const creationFingerprint = fingerprintMutableEvent(event.type, event);
  const existing = context.snapshot.runtime_context_json.stage_sessions?.[event.stage];
  if (existing && sameRootCreate(existing, event)) {
    if (existing.creation_fingerprint === creationFingerprint) return;
    reject(context, "managed_stage_identity_mismatch", "Managed root creation replay does not match the active session.");
    return;
  }
  if (existing) {
    reject(context, "managed_stage_identity_mismatch", "Stage already belongs to a different managed session.");
    return;
  }
  context.appendHistory(event.type, compact(event, ["stage", "stage_session_id", "root_session_id", "root_generation", "workflow_id", "workflow_version", "workflow_digest", "root_role_digest"]));
  context.snapshot.runtime_context_json.stage_cursor = event.stage;
  const session: ManagedStageSession = {
    stage_session_id: event.stage_session_id,
    stage: event.stage,
    role_name: stage.role,
    root_session_id: event.root_session_id,
    root_session_file: event.session_file,
    workflow_id: event.workflow_id,
    workflow_version: event.workflow_version,
    workflow_digest: event.workflow_digest,
    root_role_digest: event.root_role_digest,
    status: "running_root_turn",
    generation: event.root_generation,
    creation_fingerprint: creationFingerprint,
    decision_round: 0,
    correction_round: 0,
    task_ids: [],
  };
  context.snapshot.runtime_context_json.stage_sessions = { ...context.snapshot.runtime_context_json.stage_sessions, [event.stage]: session };
  context.snapshot.current_session_id = event.root_session_id;
  context.snapshot.lifecycle_state = stage.lifecycle_state as IssueSnapshot["lifecycle_state"];
}

function recordRootDecision(context: ManagedStageEventContext, event: Extract<ManagedStageRuntimeEvent, { type: "managed_root_decision" }>): void {
  let decision: RootDecision;
  try {
    decision = normalizeDecisionForPersistence(event.decision);
  } catch {
    reject(context, "managed_stage_invalid_decision", "Managed root decision contains unsafe durable fields.");
    return;
  }
  const session = sessionForId(context, event.stage_session_id);
  if (!session || !matchesActiveRoot(context, session, event) || !hasRootStatus(session, activeRootStatuses) || !sameRootRevision(session, event.workflow_digest, event.root_role_digest) || !sameDecisionIdentity(context.snapshot, session, decision)) {
    reject(context, "managed_stage_identity_mismatch", "Managed decision does not match the active issue, stage, or revision.");
    return;
  }
  let decisionFingerprint: string;
  try {
    validateArtifactPayload({ ...decision, workflow_digest: event.workflow_digest, root_role_digest: event.root_role_digest }, context.workflow);
    decisionFingerprint = fingerprintDecision(decision);
  } catch {
    reject(context, "managed_stage_invalid_decision", "Managed root decision failed validation.");
    return;
  }
  if (isExactDecisionReplay(session, decision, decisionFingerprint)) {
    return;
  }
  if (!isNextDecision(session, decision)) {
    reject(context, "managed_stage_invalid_decision", "Managed decision id and round must advance together.");
    return;
  }
  if (decision.kind !== "delegate") {
    const historyPayload: Record<string, unknown> = {
      ...compact(event, ["stage_session_id", "workflow_digest", "root_role_digest"]),
      decision_id: decision.decision_id,
      decision_round: decision.decision_round,
      decision_fingerprint: decisionFingerprint,
      decision_kind: decision.kind,
    };
    if (decision.kind === "pass") {
      historyPayload.assessment_id = decision.assessment.assessment_id;
      historyPayload.recommendation = decision.assessment.recommendation;
      historyPayload.stage_artifact = {
        artifact_kind: decision.stage_artifact.artifact_kind,
        status: decision.stage_artifact.status,
        summary: decision.stage_artifact.summary,
        evidence_refs: [...decision.stage_artifact.evidence_refs],
        ...(decision.stage_artifact.failure_owner === undefined ? {} : { failure_owner: decision.stage_artifact.failure_owner }),
      };
      const stageArtifacts = recordValue(context.snapshot.runtime_context_json.managed_stage_artifacts);
      const stageAssessments = recordValue(context.snapshot.runtime_context_json.managed_stage_assessments);
      context.snapshot.runtime_context_json.managed_stage_artifacts = {
        ...stageArtifacts,
        [session.stage]: structuredClone(decision.stage_artifact),
      };
      context.snapshot.runtime_context_json.managed_stage_assessments = {
        ...stageAssessments,
        [session.stage]: structuredClone(decision.assessment),
      };
    }
    context.appendHistory(event.type, historyPayload);
    session.decision_id = decision.decision_id;
    session.decision_fingerprint = decisionFingerprint;
    session.decision_round = decision.decision_round;
    session.status = decision.kind === "pass" ? "assessing" : decision.kind === "blocked" ? "blocked" : "waiting_children";
    return;
  }
  const role = context.workflow.roles[session.role_name];
  const profiles = context.workflow.agent_profiles ?? {};
  const runtimeChildTimeout = context.managedChildTimeoutSeconds;
  if (!role?.delegation || !positiveInteger(role.timeout_seconds) || !positiveInteger(runtimeChildTimeout) || decision.tasks.length > role.delegation.max_tasks || !isAbsolute(event.task_workspace_path)) {
    reject(context, "managed_stage_invalid_decision", "Managed decision exceeds delegation policy.");
    return;
  }
  const profileDigests = validatedProfileDigests(event.profile_digests, decision.tasks, profiles);
  if (!profileDigests) {
    reject(context, "managed_stage_invalid_decision", "Managed task profile digests do not exactly match delegated task profiles.");
    return;
  }
  const persistedTasks = context.snapshot.runtime_context_json.managed_tasks ?? {};
  if (decision.tasks.some((definition) => persistedTasks[definition.task_id] !== undefined)) {
    reject(context, "managed_stage_invalid_decision", "Managed decisions cannot replace persisted task ids.");
    return;
  }
  const tasks: Record<string, ManagedTask> = {};
  for (const definition of decision.tasks) {
    const profile = profiles[definition.profile];
    const profileDigest = profileDigests[definition.profile];
    if (!profile || !role.delegation.allowed_profiles.includes(definition.profile) || !digest(profileDigest)) {
      reject(context, "managed_stage_revision_mismatch", "Managed task profile or revision digest is not authorized.");
      return;
    }
    if (!positiveInteger(definition.timeout_seconds) || definition.timeout_seconds > role.timeout_seconds || definition.timeout_seconds > runtimeChildTimeout) {
      reject(context, "managed_stage_invalid_decision", "Managed task timeout exceeds its root or runtime limit.");
      return;
    }
    tasks[definition.task_id] = {
      stage_session_id: session.stage_session_id,
      stage: session.stage,
      task_id: definition.task_id,
      title: definition.title,
      objective: definition.objective,
      profile: definition.profile,
      profile_digest: profileDigest,
      required: definition.required,
      depends_on: [...definition.depends_on],
      read_scope: [...definition.read_scope],
      write_scope: [...definition.write_scope],
      workspace_mode: profile.workspace_mode,
      workspace_path: event.task_workspace_path,
      expected_result: "task_result",
      max_attempts: role.delegation.max_correction_rounds + 1,
      max_correction_rounds: role.delegation.max_correction_rounds,
      timeout_seconds: definition.timeout_seconds,
      status: "planned",
    };
  }
  try {
    const sessionTasks = Object.values(persistedTasks).filter((task) => task.stage_session_id === session.stage_session_id);
    const combinedTasks = { ...Object.fromEntries(sessionTasks.map((task) => [task.task_id, task])), ...tasks };
    validateManagedTaskDag(combinedTasks, role.delegation);
    validateParallelWriteScopes(Object.values(combinedTasks));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    reject(context, "managed_stage_invalid_decision", `Managed task graph violates its delegation policy: ${reason}`);
    return;
  }
  context.appendHistory(event.type, {
    stage_session_id: event.stage_session_id,
    decision_id: decision.decision_id,
    decision_round: decision.decision_round,
    decision_fingerprint: decisionFingerprint,
    task_ids: Object.keys(tasks).sort(),
    workflow_digest: event.workflow_digest,
    root_role_digest: event.root_role_digest,
    profile_digests: profileDigests,
  });
  context.snapshot.runtime_context_json.managed_tasks = { ...persistedTasks, ...tasks };
  session.task_ids = [...new Set([...session.task_ids, ...Object.keys(tasks)])].sort();
  session.decision_id = decision.decision_id;
  session.decision_fingerprint = decisionFingerprint;
  session.decision_round = decision.decision_round;
  session.status = "waiting_children";
}

function markTaskReady(context: ManagedStageEventContext, event: Extract<ManagedStageRuntimeEvent, { type: "managed_task_ready" }>): void {
  const task = context.snapshot.runtime_context_json.managed_tasks?.[event.task_id];
  const session = task && sessionForId(context, task.stage_session_id);
  if (!task || !session || !matchesCurrentChildSession(context, session)) {
    reject(context, "managed_stage_identity_mismatch", "Managed task is not ready in this stage session.");
    return;
  }
  const eventFingerprint = fingerprintMutableEvent(event.type, event);
  if (task.status === "ready" && task.ready_event_fingerprint === eventFingerprint) return;
  if (task.status === "ready") {
    reject(context, "managed_stage_invalid_child_state", "Managed task ready replay conflicts with the persisted task.");
    return;
  }
  if (task.status !== "planned" || !readyManagedTaskIds(context.snapshot.runtime_context_json.managed_tasks ?? {}).includes(task.task_id)) {
    reject(context, "managed_stage_invalid_child_state", "Managed task cannot transition to ready.");
    return;
  }
  context.appendHistory(event.type, compact(event, ["task_id"]));
  task.status = "ready";
  task.ready_event_fingerprint = eventFingerprint;
}

function spawnChild(context: ManagedStageEventContext, event: Extract<ManagedStageRuntimeEvent, { type: "managed_child_spawned" }>): void {
  const task = context.snapshot.runtime_context_json.managed_tasks?.[event.task_id];
  const session = task && sessionForId(context, task.stage_session_id);
  const replacedRun = event.replaces_run_id ? context.snapshot.runtime_context_json.agent_runs?.[event.replaces_run_id] : undefined;
  if (!task || !session || !matchesCurrentChildSession(context, session)) {
    reject(context, "managed_stage_identity_mismatch", "Managed child does not match the ready task, root, or pinned revision.");
    return;
  }
  const existingRun = context.snapshot.runtime_context_json.agent_runs?.[event.run_id];
  if (existingRun) {
    if (sameSpawnIdentity(existingRun, task, session, event, replacedRun)) return;
    reject(context, "managed_stage_identity_mismatch", "Managed run id already exists.");
    return;
  }
  if (event.replaces_run_id && (!replacedRun || replacedRun.run_id === event.run_id || replacedRun.task_id !== task.task_id || replacedRun.stage_session_id !== session.stage_session_id || replacedRun.status !== "lost")) {
    reject(context, "managed_stage_invalid_child_state", "Managed child replacement does not match the lost run.");
    return;
  }
  if (task.status !== "ready" || session.root_session_id !== event.parent_run_id || session.workflow_digest !== event.workflow_digest || task.profile_digest !== event.profile_digest || !digest(event.workflow_digest) || !digest(event.profile_digest)) {
    reject(context, "managed_stage_invalid_child_state", "Managed child cannot spawn from the current task state.");
    return;
  }
  context.appendHistory(event.type, compact(event, ["task_id", "run_id", "replaces_run_id", "parent_run_id", "session_id", "workflow_digest", "profile_digest"]));
  const run: ManagedAgentRun = {
    run_id: event.run_id,
    idempotency_key: `managed-run:${event.run_id}`,
    stage_session_id: task.stage_session_id,
    task_id: task.task_id,
    profile: task.profile,
    workflow_digest: event.workflow_digest,
    profile_digest: event.profile_digest,
    parent_run_id: event.parent_run_id,
    session_id: event.session_id,
    session_file: event.session_file,
    status: "queued",
    attempt: replacedRun ? replacedRun.attempt + 1 : 1,
    correction_round: session.correction_round,
    started_at: event.at,
  };
  context.snapshot.runtime_context_json.agent_runs = { ...context.snapshot.runtime_context_json.agent_runs, [run.run_id]: run };
  task.status = "queued";
  if (event.replaces_run_id) {
    const pendingCorrections = recordValue(context.snapshot.runtime_context_json.managed_pending_corrections);
    delete pendingCorrections[event.replaces_run_id];
    context.snapshot.runtime_context_json.managed_pending_corrections = pendingCorrections;
  }
}

function observeChild(context: ManagedStageEventContext, event: Extract<ManagedStageRuntimeEvent, { type: "managed_child_observed" }>): void {
  const run = context.snapshot.runtime_context_json.agent_runs?.[event.run_id];
  const task = run && context.snapshot.runtime_context_json.managed_tasks?.[run.task_id];
  const session = run && sessionForId(context, run.stage_session_id);
  if (!run || !task || !session || task.stage_session_id !== run.stage_session_id || task.task_id !== run.task_id || !matchesCurrentChildSession(context, session)) {
    reject(context, "managed_stage_identity_mismatch", "Managed child observation does not match a run.");
    return;
  }
  let telemetry: ManagedRunTelemetry | undefined;
  let capabilityReport: ManagedCapabilitySnapshot | undefined;
  try {
    telemetry = normalizeTelemetry(event.telemetry);
    capabilityReport = normalizeCapabilitySnapshot(event.capability_report);
  } catch {
    reject(context, "managed_stage_invalid_observation", "Managed child observation contains untrusted persistence data.");
    return;
  }
  const eventFingerprint = fingerprintMutableEvent(event.type, {
    run_id: event.run_id,
    status: event.status,
    telemetry,
    capability_report: capabilityReport,
    at: event.at,
  });
  if (isExactObservationReplay(run, event, telemetry, capabilityReport, eventFingerprint)) return;
  if (!isObservationTransition(run.status, event.status) || !isActiveChildTask(task.status)) {
    reject(context, "managed_stage_invalid_child_state", "Managed child observation cannot transition a terminal run or task.");
    return;
  }
  context.appendHistory(event.type, compact(event, ["run_id", "status"]));
  run.status = event.status;
  run.last_observed_at = event.at;
  if (telemetry) run.telemetry = telemetry;
  if (capabilityReport) run.capability_report = capabilityReport;
  run.observation_fingerprint = eventFingerprint;
  if (event.status === "running") task.status = "running";
}

function recordChildResult(context: ManagedStageEventContext, event: Extract<ManagedStageRuntimeEvent, { type: "managed_child_result" }>): void {
  const run = context.snapshot.runtime_context_json.agent_runs?.[event.run_id];
  const task = context.snapshot.runtime_context_json.managed_tasks?.[event.task_id];
  const session = run && task && sessionForId(context, run.stage_session_id);
  if (!run || !task || !session || run.task_id !== task.task_id || task.stage_session_id !== session.stage_session_id || !matchesCurrentChildSession(context, session) || !sameTaskResultIdentity(context.snapshot, run, task, event.result)) {
    reject(context, "managed_stage_identity_mismatch", "Managed task result does not match its run, task, or stage session.");
    return;
  }
  try {
    validateArtifactPayload(event.result, context.workflow);
  } catch {
    reject(context, "managed_stage_invalid_result", "Managed task result failed artifact validation.");
    return;
  }
  let telemetry: ManagedRunTelemetry | undefined;
  try {
    telemetry = normalizeTelemetry(event.telemetry);
  } catch {
    reject(context, "managed_stage_invalid_observation", "Managed child result contains untrusted telemetry.");
    return;
  }
  const resultFingerprint = fingerprintTaskResult(event);
  if (isTerminalRun(run.status)) {
    if (isExactResultReplay(run, task, event, resultFingerprint)) return;
    reject(context, "managed_stage_invalid_child_state", "Managed task result conflicts with a terminal run.");
    return;
  }
  if (!isActiveChildRun(run.status) || !isActiveChildTask(task.status)) {
    reject(context, "managed_stage_invalid_child_state", "Managed task result cannot transition the current run or task state.");
    return;
  }
  context.appendHistory(event.type, {
    run_id: event.run_id,
    task_id: event.task_id,
    artifact_id: event.artifact_id,
    status: event.result.status,
  });
  run.status = runStatus(event.result.status);
  run.result_artifact_id = event.artifact_id;
  run.result_fingerprint = resultFingerprint;
  run.ended_at = event.at;
  run.last_observed_at = event.at;
  if (telemetry) run.telemetry = telemetry;
  task.status = resultTaskStatus(event.result.status);
  const taskResults = recordValue(context.snapshot.runtime_context_json.managed_task_results);
  context.snapshot.runtime_context_json.managed_task_results = {
    ...taskResults,
    [task.task_id]: {
      artifact_id: event.artifact_id,
      run_id: run.run_id,
      task_id: task.task_id,
      profile: task.profile,
      status: event.result.status,
      summary: event.result.summary,
      evidence_refs: [...event.result.evidence_refs],
      observed_at: event.result.observed_at,
    },
  };
}

function acceptTaskResult(
  context: ManagedStageEventContext,
  event: Extract<ManagedStageRuntimeEvent, { type: "managed_task_result_accepted" }>,
): void {
  const session = sessionForId(context, event.stage_session_id);
  const run = context.snapshot.runtime_context_json.agent_runs?.[event.run_id];
  const task = context.snapshot.runtime_context_json.managed_tasks?.[event.task_id];
  if (
    !session || !run || !task ||
    run.stage_session_id !== session.stage_session_id ||
    task.stage_session_id !== session.stage_session_id ||
    run.task_id !== task.task_id ||
    run.status !== "succeeded" ||
    task.status !== "result_received" ||
    run.result_artifact_id !== event.artifact_id
  ) {
    reject(context, "managed_stage_invalid_child_state", "Managed task result cannot be accepted from its current state.");
    return;
  }
  task.status = "accepted";
  task.accepted_result_artifact_id = event.artifact_id;
  const pendingCorrections = recordValue(context.snapshot.runtime_context_json.managed_pending_corrections);
  delete pendingCorrections[run.run_id];
  context.snapshot.runtime_context_json.managed_pending_corrections = pendingCorrections;
  context.appendHistory("task_result_accepted", compact(event, ["stage_session_id", "task_id", "run_id", "artifact_id"]));
}

function cancelManagedStage(context: ManagedStageEventContext, event: Extract<ManagedStageRuntimeEvent, { type: "managed_stage_cancelled" }>): void {
  const session = sessionForId(context, event.stage_session_id);
  const task = event.task_id ? context.snapshot.runtime_context_json.managed_tasks?.[event.task_id] : undefined;
  const run = event.run_id ? context.snapshot.runtime_context_json.agent_runs?.[event.run_id] : undefined;
  if (!session || !matchesActiveRoot(context, session, event) || (event.task_id !== undefined && !task) || (event.run_id !== undefined && !run) || (task && task.stage_session_id !== session.stage_session_id) || (run && run.stage_session_id !== session.stage_session_id) || (task && run && run.task_id !== task.task_id)) {
    reject(context, "managed_stage_identity_mismatch", "Managed cancellation does not belong to the stage session.");
    return;
  }
  const eventFingerprint = fingerprintMutableEvent(event.type, event);
  if (!task && !run && session.status === "blocked" && session.last_mutation_fingerprint === eventFingerprint) return;
  if (!task && !run && session.status === "blocked") {
    reject(context, "managed_stage_invalid_child_state", "Managed stage cancellation replay conflicts with the persisted session.");
    return;
  }
  if ((task || run) && isExactCancellationReplay(task, run, eventFingerprint)) return;
  const allowedStatuses = task || run
    ? [...cancellableRootStatuses, "cancelling", "blocked"]
    : [...cancellableRootStatuses, "cancelling"];
  if (!hasRootStatus(session, allowedStatuses)) {
    reject(context, "managed_stage_identity_mismatch", "Managed cancellation does not belong to the stage session.");
    return;
  }
  if ((task && !isCancellableTask(task.status)) || (run && !isActiveChildRun(run.status))) {
    reject(context, "managed_stage_invalid_child_state", "Managed cancellation cannot overwrite terminal state.");
    return;
  }
  context.appendHistory(event.type, compact(event, ["stage_session_id", "task_id", "run_id"]));
  if (task) task.status = "cancelled";
  if (task) task.cancellation_fingerprint = eventFingerprint;
  if (run) run.status = "cancelled";
  if (run) run.cancellation_fingerprint = eventFingerprint;
  if (!task && !run) {
    session.status = "blocked";
    session.last_mutation_fingerprint = eventFingerprint;
    const cancellations = recordValue(context.snapshot.runtime_context_json.managed_stage_cancellations);
    context.snapshot.runtime_context_json.managed_stage_cancellations = {
      ...cancellations,
      [session.stage_session_id]: { status: "completed", at: event.at },
    };
  }
}

function completeManagedStage(
  context: ManagedStageEventContext,
  event: Extract<ManagedStageRuntimeEvent, { type: "managed_stage_completed" }>,
): void {
  const session = sessionForId(context, event.stage_session_id);
  if (!session || !matchesActiveRoot(context, session, event) || session.status !== "assessing") {
    reject(context, "managed_stage_identity_mismatch", "Managed stage completion does not match the active assessed root.");
    return;
  }
  const stage = context.workflow.stages[session.stage];
  const target = event.transition === "advance"
    ? stage?.on_pass ?? stage?.on_success
    : event.transition === "retry"
      ? stage?.on_failed_retryable ?? stage?.on_fail_retryable ?? session.stage
      : event.transition === "return"
        ? stage?.on_failed_terminal ?? stage?.on_fail_terminal
        : undefined;
  const targetStage = target && context.workflow.stages[target];
  if (!target || !targetStage) {
    reject(context, "managed_stage_invalid_decision", `Managed stage ${session.stage} has no ${event.transition} transition target.`);
    return;
  }
  session.status = "completed";
  context.snapshot.runtime_context_json.stage_cursor = target;
  context.snapshot.lifecycle_state = targetStage.lifecycle_state as IssueSnapshot["lifecycle_state"];
  if (event.transition === "advance" && session.stage === "verification") {
    delete context.snapshot.runtime_context_json.managed_correction_feedback;
    delete context.snapshot.runtime_context_json.managed_pending_corrections;
  }
  const targetSession = context.snapshot.runtime_context_json.stage_sessions?.[target];
  if (targetSession?.status === "suspended") {
    targetSession.resume_requested = true;
    targetSession.root_session_status = "unknown";
  }
  delete context.snapshot.current_session_id;
  delete context.snapshot.runtime_context_json.owner_lease;
  context.appendHistory(event.type, {
    stage_session_id: session.stage_session_id,
    transition: event.transition,
    target_stage: target,
  });
}

function updateRoot(
  context: ManagedStageEventContext,
  stageSessionId: string,
  event: Extract<ManagedStageRuntimeEvent, { root_session_id: string; root_generation: number }>,
  allowedStatuses: readonly ManagedStageSession["status"][],
  mutate: (session: ManagedStageSession) => string | undefined,
  historyPayload = rootHistoryPayload(event),
  isExactReplay?: (session: ManagedStageSession) => boolean,
  requireCurrent = true,
): void {
  const eventFingerprint = fingerprintMutableEvent(event.type, event);
  const session = sessionForId(context, stageSessionId);
  if (!session || !(requireCurrent ? matchesActiveRoot(context, session, event) : matchesRootIdentity(context, session, event))) {
    reject(context, "managed_stage_identity_mismatch", "Managed stage session does not belong to this issue.");
    return;
  }
  if (isExactReplay?.(session)) {
    if (session.last_mutation_fingerprint === eventFingerprint) return;
    reject(context, "managed_stage_identity_mismatch", "Managed stage event replay does not match the active session.");
    return;
  }
  if (!hasRootStatus(session, allowedStatuses)) {
    reject(context, "managed_stage_identity_mismatch", "Managed stage session does not belong to this issue.");
    return;
  }
  const failure = mutate(session);
  if (failure) {
    reject(context, failure, "Managed stage event failed identity validation.");
    return;
  }
  session.last_mutation_fingerprint = eventFingerprint;
  context.appendHistory(event.type, historyPayload);
}

function sessionForId(context: ManagedStageEventContext, stageSessionId: string): ManagedStageSession | undefined {
  return Object.values(context.snapshot.runtime_context_json.stage_sessions ?? {}).find((session) => session.stage_session_id === stageSessionId);
}

function sameRootRevision(session: ManagedStageSession, workflowDigest: string, rootRoleDigest: string): boolean {
  return session.workflow_digest === workflowDigest && session.root_role_digest === rootRoleDigest && digest(workflowDigest) && digest(rootRoleDigest);
}

function matchesActiveRoot(
  context: ManagedStageEventContext,
  session: ManagedStageSession,
  event: { root_session_id: string; root_generation: number },
): boolean {
  return matchesRootIdentity(context, session, event) &&
    session.root_session_id === context.snapshot.current_session_id;
}

function matchesRootIdentity(
  context: ManagedStageEventContext,
  session: ManagedStageSession,
  event: { root_session_id: string; root_generation: number },
): boolean {
  return session.stage === context.snapshot.runtime_context_json.stage_cursor &&
    session.root_session_id === event.root_session_id &&
    session.generation === event.root_generation &&
    positiveGeneration(event.root_generation);
}

function matchesCurrentChildSession(context: ManagedStageEventContext, session: ManagedStageSession): boolean {
  return session.stage === context.snapshot.runtime_context_json.stage_cursor &&
    hasRootStatus(session, [...activeRootStatuses, "suspended"]) &&
    (session.status === "suspended" || session.root_session_id === context.snapshot.current_session_id);
}

function isExactRootReplacement(
  context: ManagedStageEventContext,
  event: Extract<ManagedStageRuntimeEvent, { type: "managed_stage_root_replaced" }>,
  reason: string,
  eventFingerprint: string,
): boolean {
  const session = sessionForId(context, event.stage_session_id);
  return session !== undefined &&
    session.stage === context.snapshot.runtime_context_json.stage_cursor &&
    session.root_session_id === context.snapshot.current_session_id &&
    session.replaced_session_id === event.root_session_id &&
    session.root_session_id === event.replacement_root_session_id &&
    session.root_session_file === event.replacement_session_file &&
    session.generation === event.replacement_root_generation &&
    event.root_generation + 1 === event.replacement_root_generation &&
    session.replacement_reason === reason &&
    session.status === "running_root_turn" &&
    session.last_mutation_fingerprint === eventFingerprint;
}

function sameRootCreate(
  session: ManagedStageSession,
  event: Extract<ManagedStageRuntimeEvent, { type: "managed_stage_root_created" }>,
): boolean {
  return session.stage_session_id === event.stage_session_id &&
    session.root_session_id === event.root_session_id &&
    session.root_session_file === event.session_file &&
    session.generation === event.root_generation &&
    session.workflow_id === event.workflow_id &&
    session.workflow_version === event.workflow_version &&
    session.workflow_digest === event.workflow_digest &&
    session.root_role_digest === event.root_role_digest;
}

function validatedProfileDigests(
  value: unknown,
  definitions: Extract<RootDecision, { kind: "delegate" }>["tasks"],
  profiles: NonNullable<WorkflowDefinition["agent_profiles"]>,
): Record<string, string> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const entries = Object.entries(value);
  if (entries.length > 100) return undefined;
  const expectedProfiles = new Set(definitions.map((definition) => definition.profile));
  if (entries.length !== expectedProfiles.size) return undefined;
  const validated: Record<string, string> = {};
  for (const [name, value] of entries) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(name) || !expectedProfiles.has(name) || !profiles[name] || !digest(value)) {
      return undefined;
    }
    validated[name] = value;
  }
  return Object.keys(validated).length === expectedProfiles.size ? validated : undefined;
}

function sameDecisionIdentity(snapshot: IssueSnapshot, session: ManagedStageSession, decision: RootDecision): boolean {
  return decision.stage === session.stage && decision.stage_session_id === session.stage_session_id && decision.issue_number === issueNumber(snapshot);
}

function isExactDecisionReplay(session: ManagedStageSession, decision: RootDecision, fingerprint: string): boolean {
  return session.decision_id === decision.decision_id &&
    session.decision_round === decision.decision_round &&
    session.decision_fingerprint === fingerprint;
}

function isNextDecision(session: ManagedStageSession, decision: RootDecision): boolean {
  return decision.decision_round === session.decision_round + 1 && session.decision_id !== decision.decision_id;
}

function sameTaskResultIdentity(snapshot: IssueSnapshot, run: ManagedAgentRun, task: ManagedTask, result: TaskResult): boolean {
  return result.issue_number === issueNumber(snapshot) && result.stage === task.stage && result.stage_session_id === task.stage_session_id && result.task_id === task.task_id && result.run_id === run.run_id && result.profile === task.profile;
}

function sameSpawnIdentity(
  run: ManagedAgentRun,
  task: ManagedTask,
  session: ManagedStageSession,
  event: Extract<ManagedStageRuntimeEvent, { type: "managed_child_spawned" }>,
  replacedRun?: ManagedAgentRun,
): boolean {
  return run.idempotency_key === `managed-run:${event.run_id}` &&
    run.stage_session_id === task.stage_session_id &&
    run.task_id === task.task_id &&
    run.profile === task.profile &&
    run.workflow_digest === event.workflow_digest &&
    run.profile_digest === event.profile_digest &&
    run.parent_run_id === event.parent_run_id &&
    run.session_id === event.session_id &&
    run.session_file === event.session_file &&
    run.attempt === (replacedRun ? replacedRun.attempt + 1 : 1) &&
    run.correction_round === session.correction_round &&
    run.started_at === event.at;
}

function isExactObservationReplay(
  run: ManagedAgentRun,
  event: Extract<ManagedStageRuntimeEvent, { type: "managed_child_observed" }>,
  telemetry: ManagedRunTelemetry | undefined,
  capabilityReport: ManagedCapabilitySnapshot | undefined,
  eventFingerprint: string,
): boolean {
  return run.status === event.status &&
    run.last_observed_at === event.at &&
    sameNormalizedValue(run.telemetry, telemetry) &&
    sameNormalizedValue(run.capability_report, capabilityReport) &&
    run.observation_fingerprint === eventFingerprint;
}

function isObservationTransition(
  current: ManagedAgentRun["status"],
  next: Extract<ManagedStageRuntimeEvent, { type: "managed_child_observed" }> ["status"],
): boolean {
  return (current === "queued" && (next === "queued" || next === "running" || next === "cancelling")) ||
    (current === "running" && (next === "running" || next === "cancelling")) ||
    (current === "cancelling" && next === "cancelling");
}

function isActiveChildRun(status: ManagedAgentRun["status"]): status is "queued" | "running" | "cancelling" {
  return status === "queued" || status === "running" || status === "cancelling";
}

function isTerminalRun(status: ManagedAgentRun["status"]): boolean {
  return !isActiveChildRun(status);
}

function isActiveChildTask(status: ManagedTask["status"]): status is "queued" | "running" {
  return status === "queued" || status === "running";
}

function isCancellableTask(status: ManagedTask["status"]): boolean {
  return status === "planned" || status === "ready" || status === "queued" || status === "running";
}

function isExactCancellationReplay(task: ManagedTask | undefined, run: ManagedAgentRun | undefined, eventFingerprint: string): boolean {
  return (task === undefined || task.status === "cancelled" && task.cancellation_fingerprint === eventFingerprint) &&
    (run === undefined || run.status === "cancelled" && run.cancellation_fingerprint === eventFingerprint);
}

function isExactResultReplay(
  run: ManagedAgentRun,
  task: ManagedTask,
  event: Extract<ManagedStageRuntimeEvent, { type: "managed_child_result" }>,
  resultFingerprint: string,
): boolean {
  return run.result_artifact_id === event.artifact_id &&
    run.status === runStatus(event.result.status) &&
    task.status === resultTaskStatus(event.result.status) &&
    run.result_fingerprint === resultFingerprint;
}

function fingerprintDecision(decision: RootDecision): string {
  return createHash("sha256").update(JSON.stringify(canonicalValue(decision))).digest("hex");
}

function fingerprintCorrection(actions: RootCorrectionAction[]): string {
  return createHash("sha256").update(JSON.stringify(canonicalValue(actions))).digest("hex");
}

function fingerprintTaskResult(event: Extract<ManagedStageRuntimeEvent, { type: "managed_child_result" }>): string {
  return fingerprintMutableEvent(event.type, {
    run_id: event.run_id,
    task_id: event.task_id,
    artifact_id: event.artifact_id,
    result: event.result,
    at: event.at,
  });
}

function fingerprintMutableEvent(type: string, value: unknown): string {
  return createHash("sha256").update(JSON.stringify(canonicalValue({ type, value }))).digest("hex");
}

function sameNormalizedValue(left: unknown, right: unknown): boolean {
  if (left === undefined || right === undefined) return left === right;
  return JSON.stringify(canonicalValue(left)) === JSON.stringify(canonicalValue(right));
}

function arraysEqual(left: readonly string[] | undefined, right: readonly string[]): boolean {
  return left !== undefined && left.length === right.length && left.every((value, index) => value === right[index]);
}

function canonicalValue(value: unknown): unknown {
  if (value === undefined) return undefined;
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (typeof value !== "object" || value === null || Object.getPrototypeOf(value) !== Object.prototype) {
    throw new Error("Managed decision is not canonicalizable");
  }
  return Object.fromEntries(Object.entries(value as Record<string, unknown>)
    .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
    .map(([key, nested]) => [key, canonicalValue(nested)]));
}

function matchesIssue(snapshot: IssueSnapshot, stageSessionId: string, stage: string, generation: number): boolean {
  const match = /^stage:(?:github:)?(\d+):([A-Za-z0-9._-]+):(\d+)$/.exec(stageSessionId);
  return match !== null && Number(match[1]) === issueNumber(snapshot) && match[2] === stage && Number(match[3]) === generation;
}

function issueNumber(snapshot: IssueSnapshot): number {
  const packet = snapshot.runtime_context_json.issue_packet;
  if (typeof packet === "object" && packet !== null && "issue_number" in packet) {
    const value = Number((packet as { issue_number?: unknown }).issue_number);
    if (Number.isFinite(value)) return value;
  }
  return Number(snapshot.issue_id.split(":").at(-1));
}

function runStatus(status: TaskResult["status"]): ManagedAgentRun["status"] {
  if (status === "succeeded") return "succeeded";
  if (status === "blocked") return "blocked";
  return "failed";
}

function resultTaskStatus(status: TaskResult["status"]): ManagedTask["status"] {
  if (status === "succeeded") return "result_received";
  if (status === "blocked") return "blocked";
  return "failed";
}

function compact(event: Record<string, unknown>, keys: string[]): Record<string, unknown> {
  return Object.fromEntries(keys.flatMap((key) => event[key] === undefined ? [] : [[key, event[key]]]));
}

function recordValue(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function rootHistoryPayload(event: Record<string, unknown>, durableFields: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ...compact(event, ["stage_session_id", "root_session_id", "root_generation", "root_session_status", "assessment_id"]),
    ...durableFields,
  };
}

function hasRootStatus(session: ManagedStageSession, allowedStatuses: readonly ManagedStageSession["status"][]): boolean {
  return allowedStatuses.includes(session.status);
}

function normalizeDurableCodes(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length > 32) return undefined;
  const codes: string[] = [];
  for (const entry of value) {
    const code = normalizeDurableCode(entry);
    if (!code) return undefined;
    codes.push(code);
  }
  return codes;
}

function normalizeDurableCode(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length === 0 || value.length > 128 || !/^[A-Za-z][A-Za-z0-9._:-]*$/.test(value) || redactSecrets(value) !== value) {
    return undefined;
  }
  const unsafeParts = new Set(["log", "raw", "prompt", "yaml", "yml", "profile", "transcript", "secret", "token", "password", "authorization", "apikey", "api", "key"]);
  return value.split(/[._:-]+/).some((part) => unsafeParts.has(part.toLowerCase())) ? undefined : value;
}

function normalizeManagedEvent(event: ManagedStageRuntimeEvent): ManagedStageRuntimeEvent | undefined {
  try {
    const at = normalizeSafeEventString(event.at);
    switch (event.type) {
      case "managed_stage_root_created":
        return { ...event, at, stage: normalizeSafeEventString(event.stage), stage_session_id: normalizeSafeEventString(event.stage_session_id), root_session_id: normalizeSafeEventString(event.root_session_id), session_file: normalizeSafeEventString(event.session_file), workflow_id: normalizeSafeEventString(event.workflow_id), workflow_version: normalizeSafeEventString(event.workflow_version), workflow_digest: normalizeSafeEventString(event.workflow_digest), root_role_digest: normalizeSafeEventString(event.root_role_digest) };
      case "managed_stage_root_resumed":
      case "managed_stage_root_suspended":
      case "managed_stage_reconciled":
        return { ...event, at, stage_session_id: normalizeSafeEventString(event.stage_session_id), root_session_id: normalizeSafeEventString(event.root_session_id) };
      case "managed_stage_root_replaced":
        return { ...event, at, stage_session_id: normalizeSafeEventString(event.stage_session_id), root_session_id: normalizeSafeEventString(event.root_session_id), replacement_root_session_id: normalizeSafeEventString(event.replacement_root_session_id), replacement_session_file: normalizeSafeEventString(event.replacement_session_file), reason: normalizeSafeEventString(event.reason) };
      case "managed_root_decision":
        return { ...event, at, stage_session_id: normalizeSafeEventString(event.stage_session_id), root_session_id: normalizeSafeEventString(event.root_session_id), workflow_digest: normalizeSafeEventString(event.workflow_digest), root_role_digest: normalizeSafeEventString(event.root_role_digest), profile_digests: normalizeProfileDigestMap(event.profile_digests), task_workspace_path: normalizeSafeEventString(event.task_workspace_path) };
      case "managed_task_ready":
        return { ...event, at, task_id: normalizeSafeEventString(event.task_id) };
      case "managed_child_spawned":
        return { ...event, at, task_id: normalizeSafeEventString(event.task_id), run_id: normalizeSafeEventString(event.run_id), replaces_run_id: event.replaces_run_id === undefined ? undefined : normalizeSafeEventString(event.replaces_run_id), parent_run_id: normalizeSafeEventString(event.parent_run_id), session_id: normalizeSafeEventString(event.session_id), session_file: normalizeSafeEventString(event.session_file), workflow_digest: normalizeSafeEventString(event.workflow_digest), profile_digest: normalizeSafeEventString(event.profile_digest) };
      case "managed_child_observed":
        return { ...event, at, run_id: normalizeSafeEventString(event.run_id) };
      case "managed_child_result":
        return { ...event, at, run_id: normalizeSafeEventString(event.run_id), task_id: normalizeSafeEventString(event.task_id), artifact_id: normalizeSafeEventString(event.artifact_id) };
      case "managed_task_result_accepted":
        return { ...event, at, stage_session_id: normalizeSafeEventString(event.stage_session_id), run_id: normalizeSafeEventString(event.run_id), task_id: normalizeSafeEventString(event.task_id), artifact_id: normalizeSafeEventString(event.artifact_id) };
      case "managed_root_assessed":
        return { ...event, at, stage_session_id: normalizeSafeEventString(event.stage_session_id), root_session_id: normalizeSafeEventString(event.root_session_id), assessment_id: normalizeSafeEventString(event.assessment_id) };
      case "managed_root_corrected":
        return { ...event, at, stage_session_id: normalizeSafeEventString(event.stage_session_id), root_session_id: normalizeSafeEventString(event.root_session_id), actions: event.actions.map((action) => ({ ...action, task_id: normalizeSafeEventString(action.task_id), target_run_id: normalizeSafeEventString(action.target_run_id), reason: normalizeSafeEventString(action.reason), required_corrections: action.required_corrections.map((value) => normalizeSafeEventString(value)), evidence_refs: action.evidence_refs.map((value) => normalizeSafeEventString(value)) })) };
      case "managed_stage_barrier":
        return { ...event, at, stage_session_id: normalizeSafeEventString(event.stage_session_id), root_session_id: normalizeSafeEventString(event.root_session_id), blockers: event.blockers.map((value) => normalizeSafeEventString(value)) };
      case "managed_stage_cancel_requested":
        return { ...event, at, stage_session_id: normalizeSafeEventString(event.stage_session_id), root_session_id: normalizeSafeEventString(event.root_session_id) };
      case "managed_stage_cancelled":
        return { ...event, at, stage_session_id: normalizeSafeEventString(event.stage_session_id), root_session_id: normalizeSafeEventString(event.root_session_id), task_id: event.task_id === undefined ? undefined : normalizeSafeEventString(event.task_id), run_id: event.run_id === undefined ? undefined : normalizeSafeEventString(event.run_id) };
      case "managed_stage_completed":
        return { ...event, at, stage_session_id: normalizeSafeEventString(event.stage_session_id), root_session_id: normalizeSafeEventString(event.root_session_id) };
    }
  } catch {
    return undefined;
  }
}

function normalizeDecisionForPersistence(decision: RootDecision): RootDecision {
  const envelope = {
    decision_id: normalizeSafeEventString(decision.decision_id),
    stage: normalizeSafeEventString(decision.stage),
    stage_session_id: normalizeSafeEventString(decision.stage_session_id),
  };
  if (decision.kind !== "delegate") return { ...decision, ...envelope };
  return {
    ...decision,
    ...envelope,
    tasks: decision.tasks.map((task) => ({
      ...task,
      task_id: normalizeSafeEventString(task.task_id),
      title: normalizeSafeEventString(task.title),
      objective: normalizeSafeEventString(task.objective, 5_000),
      profile: normalizeSafeEventString(task.profile),
      depends_on: task.depends_on.map((value) => normalizeSafeEventString(value)),
      read_scope: task.read_scope.map((value) => normalizeSafeEventString(value)),
      write_scope: task.write_scope.map((value) => normalizeSafeEventString(value)),
    })),
  };
}

function normalizeProfileDigestMap(value: Record<string, string>): Record<string, string> {
  const entries = Object.entries(value);
  if (entries.length > 100) throw new Error("too many profile digests");
  return Object.fromEntries(entries.map(([name, digest]) => [normalizeSafeEventString(name), normalizeSafeEventString(digest)]));
}

function normalizeSafeEventString(value: unknown, maxLength = 1_000): string {
  if (typeof value !== "string" || value.length === 0 || value.length > maxLength || /[\u0000-\u001F\u007F]/.test(value) || redactSecrets(value) !== value || /raw[_-]?(?:log|prompt|profile|yaml|yml|transcript)|(?:system|user)[_-]?prompt|(?:profile|workflow)[_-]?(?:yaml|yml)|transcript/i.test(value)) {
    throw new Error("unsafe managed event string");
  }
  return value;
}

function digest(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

function positiveGeneration(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function positiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function normalizeTelemetry(value: unknown): ManagedRunTelemetry | undefined {
  if (value === undefined) return undefined;
  rejectUnsafeObservationValue(value);
  const record = recordWithOnly(value, ["duration_ms", "error_count", "token_usage", "cost"]);
  const telemetry: ManagedRunTelemetry = {};
  if (record.duration_ms !== undefined) telemetry.duration_ms = nonnegativeFinite(record.duration_ms);
  if (record.error_count !== undefined) telemetry.error_count = nonnegativeFinite(record.error_count);
  if (record.token_usage !== undefined) {
    const usage = recordWithOnly(record.token_usage, ["input", "output", "cache_read", "cache_write", "total"]);
    const normalized: NonNullable<ManagedRunTelemetry["token_usage"]> = {};
    for (const key of ["input", "output", "cache_read", "cache_write", "total"] as const) {
      if (usage[key] !== undefined) normalized[key] = nonnegativeFinite(usage[key]);
    }
    telemetry.token_usage = normalized;
  }
  if (record.cost !== undefined) {
    const cost = recordWithOnly(record.cost, ["estimated_usd", "known"]);
    const normalized: NonNullable<ManagedRunTelemetry["cost"]> = {};
    if (cost.estimated_usd !== undefined) normalized.estimated_usd = nonnegativeFinite(cost.estimated_usd);
    if (cost.known !== undefined) {
      if (typeof cost.known !== "boolean") throw new Error("invalid cost known flag");
      normalized.known = cost.known;
    }
    telemetry.cost = normalized;
  }
  return telemetry;
}

function normalizeCapabilitySnapshot(value: unknown): ManagedCapabilitySnapshot | undefined {
  if (value === undefined) return undefined;
  rejectUnsafeObservationValue(value);
  const record = recordWithOnly(value, ["host", "capabilities", "observed_at"]);
  if (record.host !== "pi") throw new Error("invalid managed capability host");
  if (!Array.isArray(record.capabilities) || record.capabilities.length > managedHostCapabilityNames.length) {
    throw new Error("invalid managed capabilities");
  }
  const knownCapabilities = new Set<string>(managedHostCapabilityNames);
  const capabilities = record.capabilities.map((capability) => {
    if (typeof capability !== "string" || !knownCapabilities.has(capability)) throw new Error("unknown managed capability");
    return capability;
  });
  if (new Set(capabilities).size !== capabilities.length || typeof record.observed_at !== "string" || record.observed_at.length > 100 || Number.isNaN(Date.parse(record.observed_at))) {
    throw new Error("invalid managed capability snapshot");
  }
  return { host: "pi", capabilities, observed_at: record.observed_at };
}

function recordWithOnly(value: unknown, allowedKeys: string[]): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("invalid observation object");
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length > allowedKeys.length || keys.some((key) => !allowedKeys.includes(key))) throw new Error("unknown observation field");
  return record;
}

function nonnegativeFinite(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw new Error("invalid observation number");
  return value;
}

function rejectUnsafeObservationValue(value: unknown): void {
  if (typeof value === "string") {
    if (value.length > 5_000 || redactSecrets(value) !== value) throw new Error("unsafe observation string");
    return;
  }
  if (Array.isArray(value)) {
    if (value.length > 32) throw new Error("oversized observation array");
    value.forEach(rejectUnsafeObservationValue);
    return;
  }
  if (typeof value !== "object" || value === null) return;
  const forbiddenKeys = new Set([
    "log", "raw_log", "raw_transcript", "transcript", "raw_browser_trace", "terminal_log", "full_log",
    "raw_yaml", "raw_yml", "yaml", "yml", "profile", "raw_profile", "profile_yaml", "workflow_yaml", "raw_profile_yaml",
    "prompt", "prompt_template", "raw_prompt", "system_prompt", "user_prompt",
    "token", "access_token", "refresh_token",
  ]);
  for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
    const normalizedKey = key.toLowerCase();
    if (forbiddenKeys.has(normalizedKey) || /secret|password|authorization|api[_-]?key|access[_-]?key/.test(normalizedKey)) {
      throw new Error("unsafe observation key");
    }
    rejectUnsafeObservationValue(nested);
  }
}

function reject(context: ManagedStageEventContext, code: string, message: string): void {
  context.addMessage(code, message);
}
