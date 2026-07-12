import type {
  ManagedAgentHostAdapter,
  ManagedHostChildHandle,
  ManagedHostSessionHandle,
  ManagedHostTurnObservation,
  ManagedRootDecisionObservation,
  ManagedTaskResultObservation,
} from "../adapters/host/managed-agent.ts";
import { validateArtifactPayload } from "../runtime/artifacts.ts";
import { evaluateManagedStageBarrier, readyManagedTaskIds } from "../runtime/managed-stage-policy.ts";
import { applyRuntimeEvents, isLifecycleState, type RuntimeEvent } from "../runtime/state-machine.ts";
import { SqliteControlPlaneStore } from "../runtime/store.ts";
import type { HistoryEntry, IssueSnapshot } from "../types/control-plane.ts";
import type { ManagedAgentRun, ManagedStageSession, ManagedTask, RootDecision, TaskResult } from "../types/managed-agent.ts";
import type { RoleDefinition, WorkflowDefinition } from "../types/workflow.ts";

export interface ManagedStageRolePolicy {
  roleName: string;
  allowedProfiles: string[];
  maxTasks: number;
  maxParallel: number;
  maxDepth: 1;
}

export type ManagedStageCommand =
  | { type: "create_root"; issueId: string; stage: string; roleName: string; idempotencyKey: string }
  | { type: "run_root_turn"; stageSessionId: string; idempotencyKey: string }
  | { type: "resume_root"; stageSessionId: string; idempotencyKey: string }
  | { type: "fork_children"; stageSessionId: string; taskIds: string[]; idempotencyKey: string }
  | { type: "run_child_turn"; stageSessionId: string; runId: string; taskId: string; idempotencyKey: string }
  | { type: "resume_child"; stageSessionId: string; runId: string; taskId: string; idempotencyKey: string }
  | { type: "inspect_tree"; stageSessionId: string; idempotencyKey: string }
  | { type: "none" };

interface ManagedSupervisorState {
  rootDecisionRetries: Record<string, number>;
  taskResultRetries: Record<string, number>;
}

export function nextManagedStageCommand(input: {
  snapshot: IssueSnapshot;
  stage: string;
  role: ManagedStageRolePolicy;
  availableChildSlots: number;
}): ManagedStageCommand {
  const session = input.snapshot.runtime_context_json.stage_sessions?.[input.stage];
  if (!session) {
    return {
      type: "create_root",
      issueId: input.snapshot.issue_id,
      stage: input.stage,
      roleName: input.role.roleName,
      idempotencyKey: `managed-root:${input.snapshot.issue_id}:${input.stage}:1`,
    };
  }

  const supervisor = readSupervisorState(input.snapshot);
  const rootRetry = supervisor.rootDecisionRetries[session.stage_session_id] ?? 0;
  if (rootRetry > 0) {
    return {
      type: "resume_root",
      stageSessionId: session.stage_session_id,
      idempotencyKey: `managed-root-correction:${session.stage_session_id}:${session.decision_round + 1}:${rootRetry}`,
    };
  }

  const tasks = tasksForSession(input.snapshot, session.stage_session_id);
  const runs = runsForSession(input.snapshot, session.stage_session_id);
  const retriedRun = runs.find((run) => (supervisor.taskResultRetries[run.run_id] ?? 0) > 0);
  if (retriedRun) {
    return {
      type: "resume_child",
      stageSessionId: session.stage_session_id,
      runId: retriedRun.run_id,
      taskId: retriedRun.task_id,
      idempotencyKey: `managed-child-correction:${retriedRun.run_id}:${supervisor.taskResultRetries[retriedRun.run_id]}`,
    };
  }

  if (session.status === "running_root_turn" || session.status === "assessing") {
    return {
      type: "run_root_turn",
      stageSessionId: session.stage_session_id,
      idempotencyKey: `managed-root-turn:${session.stage_session_id}:${session.decision_round + 1}`,
    };
  }
  if (session.status === "suspended" || session.status === "lost") {
    return {
      type: "inspect_tree",
      stageSessionId: session.stage_session_id,
      idempotencyKey: `managed-tree-inspect:${session.stage_session_id}:${session.generation}`,
    };
  }
  if (session.status !== "waiting_children") return { type: "none" };

  const readyIds = readyManagedTaskIds(Object.fromEntries(tasks.map((task) => [task.task_id, task])))
    .filter((taskId) => tasks.find((task) => task.task_id === taskId)?.status !== "queued")
    .slice(0, Math.max(0, input.availableChildSlots));
  if (readyIds.length > 0) {
    return {
      type: "fork_children",
      stageSessionId: session.stage_session_id,
      taskIds: readyIds,
      idempotencyKey: `managed-fork:${session.stage_session_id}:${readyIds.join(",")}`,
    };
  }

  const queuedRun = runs.find((run) => run.status === "queued");
  if (queuedRun) {
    return {
      type: "run_child_turn",
      stageSessionId: session.stage_session_id,
      runId: queuedRun.run_id,
      taskId: queuedRun.task_id,
      idempotencyKey: `managed-child-turn:${queuedRun.run_id}:${queuedRun.attempt}`,
    };
  }

  if (tasks.length > 0 && tasks.every((task) => isTerminalTask(task.status))) {
    return {
      type: "run_root_turn",
      stageSessionId: session.stage_session_id,
      idempotencyKey: `managed-root-turn:${session.stage_session_id}:${session.decision_round + 1}`,
    };
  }
  return { type: "none" };
}

export class ManagedStageSupervisor {
  private readonly store: SqliteControlPlaneStore;
  private readonly host: ManagedAgentHostAdapter;
  private readonly workflow: WorkflowDefinition;
  private readonly now: () => string;
  private readonly managedChildTimeoutSeconds: number;
  private readonly workflowDigest: string;
  private readonly rootRoleDigests: Record<string, string>;
  private readonly profileDigests: Record<string, string>;
  private readonly workingDirectory: string;
  private readonly rootPrompt: string;
  private readonly rootCorrectionPrompt: string;
  private readonly childPrompt: (task: ManagedTask) => string;
  private readonly childCorrectionPrompt: (task: ManagedTask) => string;
  private readonly decisionRetryAttempts: number;

  constructor(input: {
    store: SqliteControlPlaneStore;
    host: ManagedAgentHostAdapter;
    workflow: WorkflowDefinition;
    now: () => string;
    managedChildTimeoutSeconds: number;
    workflowDigest: string;
    rootRoleDigests: Record<string, string>;
    profileDigests: Record<string, string>;
    workingDirectory: string;
    rootPrompt: string;
    rootCorrectionPrompt: string;
    childPrompt: (task: ManagedTask) => string;
    childCorrectionPrompt: (task: ManagedTask) => string;
    decisionRetryAttempts: number;
  }) {
    positiveInteger(input.managedChildTimeoutSeconds, "managedChildTimeoutSeconds");
    positiveInteger(input.decisionRetryAttempts, "decisionRetryAttempts");
    validateDigest(input.workflowDigest, "workflowDigest");
    validateExactDigestMap(
      input.rootRoleDigests,
      Object.entries(input.workflow.roles)
        .filter(([, role]) => role.run_mode === "managed_root")
        .map(([roleName]) => roleName),
      "rootRoleDigests",
    );
    validateExactDigestMap(input.profileDigests, Object.keys(input.workflow.agent_profiles ?? {}), "profileDigests");
    boundedPrompt(input.rootPrompt);
    boundedPrompt(input.rootCorrectionPrompt);
    this.store = input.store;
    this.host = input.host;
    this.workflow = input.workflow;
    this.now = input.now;
    this.managedChildTimeoutSeconds = input.managedChildTimeoutSeconds;
    this.workflowDigest = input.workflowDigest;
    this.rootRoleDigests = { ...input.rootRoleDigests };
    this.profileDigests = { ...input.profileDigests };
    this.workingDirectory = input.workingDirectory;
    this.rootPrompt = input.rootPrompt;
    this.rootCorrectionPrompt = input.rootCorrectionPrompt;
    this.childPrompt = input.childPrompt;
    this.childCorrectionPrompt = input.childCorrectionPrompt;
    this.decisionRetryAttempts = input.decisionRetryAttempts;
  }

  async reconcile(issueId: string): Promise<IssueSnapshot> {
    const snapshot = this.store.getIssue(issueId);
    const stage = snapshot.runtime_context_json.stage_cursor;
    if (!stage) return snapshot;
    const stageDefinition = this.workflow.stages[stage];
    const role = stageDefinition && this.workflow.roles[stageDefinition.role];
    if (!stageDefinition || !role || role.run_mode !== "managed_root" || !role.delegation) return snapshot;
    const activeRuns = runsForSession(snapshot, snapshot.runtime_context_json.stage_sessions?.[stage]?.stage_session_id ?? "")
      .filter((run) => run.status === "queued" || run.status === "running" || run.status === "cancelling").length;
    const command = nextManagedStageCommand({
      snapshot,
      stage,
      role: {
        roleName: stageDefinition.role,
        allowedProfiles: role.delegation.allowed_profiles,
        maxTasks: role.delegation.max_tasks,
        maxParallel: role.delegation.max_parallel,
        maxDepth: 1,
      },
      availableChildSlots: Math.max(0, role.delegation.max_parallel - activeRuns),
    });
    if (command.type === "none") return snapshot;

    const planned = this.persistPlanned(snapshot, command);
    switch (command.type) {
      case "create_root":
        return this.createRoot(planned, stage, role, command);
      case "run_root_turn":
        return this.runRootTurn(planned, stage, command, false);
      case "resume_root":
        return this.runRootTurn(planned, stage, command, true);
      case "fork_children":
        return this.forkChildren(planned, stage, role, command);
      case "run_child_turn":
        return this.runChildTurn(planned, command, false);
      case "resume_child":
        return this.runChildTurn(planned, command, true);
      case "inspect_tree":
        return this.inspectTree(planned, stage, command);
    }
  }

  async cancel(issueId: string, reason: string): Promise<IssueSnapshot> {
    const snapshot = this.store.getIssue(issueId);
    const stage = snapshot.runtime_context_json.stage_cursor;
    const session = stage ? snapshot.runtime_context_json.stage_sessions?.[stage] : undefined;
    if (!stage || !session) return snapshot;
    const idempotencyKey = `managed-tree-abort:${session.stage_session_id}:${session.generation}`;
    const reasonCode = boundedCode(reason);
    const cancelled = this.apply(snapshot, [{
      type: "managed_stage_cancelled",
      stage_session_id: session.stage_session_id,
      root_session_id: session.root_session_id,
      root_generation: session.generation,
      at: this.now(),
    }]);
    cancelled.history.unshift(history("managed_command_planned", this.now(), {
      command_type: "abort_tree",
      stage_session_id: session.stage_session_id,
      idempotency_key: idempotencyKey,
      reason: reasonCode,
    }));
    const planned = this.persistResult(issueId, cancelled);
    const observation = await this.host.abortTree({
      root: rootHandle(session),
      issueId,
      stageSessionId: session.stage_session_id,
      reason: reasonCode,
      idempotencyKey,
    });
    validateSessionHandle(observation.root);
    if (observation.root.sessionId !== session.root_session_id) throw new Error("Managed abort observation root identity is invalid");
    const result = this.apply(planned, [{
      type: "managed_stage_reconciled",
      stage_session_id: session.stage_session_id,
      root_session_id: session.root_session_id,
      root_generation: session.generation,
      root_session_status: observation.root.sessionStatus,
      at: observation.observedAt,
    }]);
    return this.persistResult(issueId, result);
  }

  private persistPlanned(snapshot: IssueSnapshot, command: Exclude<ManagedStageCommand, { type: "none" }>): IssueSnapshot {
    const planned = history("managed_command_planned", this.now(), {
      command_type: command.type,
      idempotency_key: command.idempotencyKey,
      ...(command.type === "create_root" ? { stage: command.stage } : { stage_session_id: command.stageSessionId }),
      ...(command.type === "fork_children" ? { task_ids: command.taskIds } : {}),
      ...(command.type === "run_child_turn" || command.type === "resume_child" ? { task_id: command.taskId, run_id: command.runId } : {}),
    });
    if (command.type !== "fork_children") {
      const next = structuredClone(snapshot);
      this.store.appendHistoryBatchAndUpdateSnapshot(snapshot.issue_id, [planned], next);
      return next;
    }
    const ready = this.apply(snapshot, command.taskIds
      .filter((taskId) => snapshot.runtime_context_json.managed_tasks?.[taskId]?.status === "planned")
      .map((taskId) => ({ type: "managed_task_ready", task_id: taskId, at: this.now() }) satisfies RuntimeEvent));
    ready.history.unshift(planned);
    return this.persistResult(snapshot.issue_id, ready);
  }

  private async createRoot(
    snapshot: IssueSnapshot,
    stage: string,
    role: RoleDefinition,
    command: Extract<ManagedStageCommand, { type: "create_root" }>,
  ): Promise<IssueSnapshot> {
    const issueNumber = issueNumberOf(snapshot);
    const stageSessionId = `stage:${snapshot.issue_id}:${stage}:1`;
    const handle = await this.host.createRoot({
      issueId: snapshot.issue_id,
      issueNumber,
      stage,
      stageSessionId,
      roleName: command.roleName,
      model: role.model ?? role.agent,
      tools: [],
      loadSkills: [...role.load_skills],
      workingDirectory: this.workingDirectory,
      prompt: this.rootPrompt,
      idempotencyKey: command.idempotencyKey,
    });
    validateSessionHandle(handle);
    const rootRoleDigest = this.rootRoleDigests[command.roleName];
    validateDigest(rootRoleDigest, `rootRoleDigests.${command.roleName}`);
    const result = this.apply(snapshot, [{
      type: "managed_stage_root_created",
      stage,
      stage_session_id: stageSessionId,
      root_session_id: handle.sessionId,
      root_generation: 1,
      session_file: handle.sessionFile,
      workflow_id: this.workflow.id,
      workflow_version: this.workflow.version,
      workflow_digest: this.workflowDigest,
      root_role_digest: rootRoleDigest,
      at: this.now(),
    }]);
    return this.persistResult(snapshot.issue_id, result);
  }

  private async runRootTurn(
    snapshot: IssueSnapshot,
    stage: string,
    command: Extract<ManagedStageCommand, { type: "run_root_turn" | "resume_root" }>,
    correction: boolean,
  ): Promise<IssueSnapshot> {
    const session = requiredSession(snapshot, stage, command.stageSessionId);
    const observation = correction
      ? await this.host.resumeSession({
          session: rootHandle(session),
          prompt: this.rootCorrectionPrompt,
          expectedArtifactKind: "root_decision",
          idempotencyKey: command.idempotencyKey,
        })
      : await this.host.runRootTurn({
          root: rootHandle(session),
          prompt: this.rootPrompt,
          expectedDecisionRound: session.decision_round + 1,
          idempotencyKey: command.idempotencyKey,
        });
    const rejection = classifyRootObservation(observation, snapshot, session, this.workflow, this.workflowDigest);
    if (rejection) return this.rejectRootDecision(snapshot, session, rejection);
    const rootObservation = observation as ManagedRootDecisionObservation;
    const profiles = rootObservation.decision.kind === "delegate"
      ? Object.fromEntries([...new Set(rootObservation.decision.tasks.map((task) => task.profile))]
        .map((profile) => [profile, this.profileDigests[profile]]))
      : {};
    const events: RuntimeEvent[] = [{
      type: "managed_root_decision",
      stage_session_id: session.stage_session_id,
      root_session_id: session.root_session_id,
      root_generation: session.generation,
      workflow_digest: this.workflowDigest,
      root_role_digest: session.root_role_digest,
      profile_digests: profiles,
      decision: rootObservation.decision,
      at: rootObservation.endedAt,
    }];
    if (rootObservation.decision.kind === "correct") {
      events.push({
        type: "managed_root_corrected",
        stage_session_id: session.stage_session_id,
        root_session_id: session.root_session_id,
        root_generation: session.generation,
        actions: rootObservation.decision.actions,
        at: rootObservation.endedAt,
      });
    }
    if (rootObservation.decision.kind === "pass") {
      events.push({
        type: "managed_root_assessed",
        stage_session_id: session.stage_session_id,
        root_session_id: session.root_session_id,
        root_generation: session.generation,
        assessment_id: rootObservation.decision.assessment.assessment_id,
        at: rootObservation.endedAt,
      });
    }
    if (rootObservation.decision.kind === "blocked") {
      events.push(exceptionEvent(
        rootObservation.endedAt,
        "managed_root_blocked",
        "root_decision",
        session.stage_session_id,
        rootObservation.decision.retryable,
      ));
    }
    const result = this.apply(snapshot, events);
    if (result.operatorMessages.length > 0) {
      return this.rejectRootDecision(snapshot, session, rootRejectionFromMessages(result.operatorMessages.map((message) => message.code)));
    }
    if (rootObservation.decision.kind === "pass") {
      const acceptedEvidence = new Set(tasksForSession(result.snapshot, session.stage_session_id)
        .map((task) => task.accepted_result_artifact_id)
        .filter((value): value is string => value !== undefined));
      const barrier = evaluateManagedStageBarrier({
        tasks: Object.fromEntries(tasksForSession(result.snapshot, session.stage_session_id).map((task) => [task.task_id, task])),
        runs: Object.fromEntries(runsForSession(result.snapshot, session.stage_session_id).map((run) => [run.run_id, run])),
        rootDecision: rootObservation.decision,
        evidenceIds: acceptedEvidence,
        delegationPolicy: this.workflow.roles[session.role_name]?.delegation,
      });
      if (barrier.status !== "accept_stage_artifact") {
        return this.rejectRootDecision(snapshot, session, "managed_root_decision_semantic_invalid");
      }
      this.completeManagedStage(result.snapshot, session, barrier.transition);
      result.history.push(history("managed_stage_completed", this.now(), {
        stage_session_id: session.stage_session_id,
        transition: barrier.transition,
        target_stage: result.snapshot.runtime_context_json.stage_cursor,
      }));
    }
    resetRootRetry(result.snapshot, session.stage_session_id);
    return this.persistResult(snapshot.issue_id, result);
  }

  private async forkChildren(
    snapshot: IssueSnapshot,
    stage: string,
    role: RoleDefinition,
    command: Extract<ManagedStageCommand, { type: "fork_children" }>,
  ): Promise<IssueSnapshot> {
    const session = requiredSession(snapshot, stage, command.stageSessionId);
    const tasks = command.taskIds.map((taskId) => requiredTask(snapshot, taskId));
    const handles = await this.host.forkChildren({
      root: rootHandle(session),
      tasks,
      profiles: profilesForTasks(this.workflow, tasks),
      maxParallel: Math.min(role.delegation?.max_parallel ?? tasks.length, tasks.length),
      idempotencyKey: command.idempotencyKey,
    });
    validateChildHandles(handles, tasks, session);
    const result = this.apply(snapshot, handles.map((handle) => ({
      type: "managed_child_spawned",
      task_id: handle.taskId,
      run_id: handle.runId,
      parent_run_id: session.root_session_id,
      session_id: handle.sessionId,
      session_file: handle.sessionFile,
      workflow_digest: this.workflowDigest,
      profile_digest: requiredTask(snapshot, handle.taskId).profile_digest,
      at: this.now(),
    })));
    return this.persistResult(snapshot.issue_id, result);
  }

  private completeManagedStage(
    snapshot: IssueSnapshot,
    session: ManagedStageSession,
    transition: "advance" | "retry" | "return" | "block" | "fail",
  ): void {
    const stage = this.workflow.stages[session.stage];
    const target = transition === "advance"
      ? stage?.on_pass ?? stage?.on_success
      : transition === "retry"
        ? stage?.on_failed_retryable ?? stage?.on_fail_retryable ?? session.stage
        : transition === "return"
          ? stage?.on_failed_terminal ?? stage?.on_fail_terminal
          : undefined;
    if (!target || !this.workflow.stages[target]) {
      throw new Error(`Managed stage ${session.stage} has no ${transition} transition target`);
    }
    const lifecycle = this.workflow.stages[target].lifecycle_state;
    if (!isLifecycleState(lifecycle)) throw new Error(`Managed target stage ${target} has invalid lifecycle ${lifecycle}`);
    const persistedSession = snapshot.runtime_context_json.stage_sessions?.[session.stage];
    if (!persistedSession) throw new Error(`Managed stage session ${session.stage_session_id} disappeared`);
    persistedSession.status = "completed";
    snapshot.runtime_context_json.stage_cursor = target;
    snapshot.lifecycle_state = lifecycle;
    delete snapshot.current_session_id;
  }

  private async runChildTurn(
    snapshot: IssueSnapshot,
    command: Extract<ManagedStageCommand, { type: "run_child_turn" | "resume_child" }>,
    correction: boolean,
  ): Promise<IssueSnapshot> {
    const run = requiredRun(snapshot, command.runId);
    const task = requiredTask(snapshot, command.taskId);
    const child = childHandle(run);
    const prompt = boundedPrompt(correction ? this.childCorrectionPrompt(task) : this.childPrompt(task));
    const observation = correction
      ? await this.host.resumeSession({ session: child, prompt, expectedArtifactKind: "task_result", idempotencyKey: command.idempotencyKey })
      : await this.host.runChildTurn({ child, prompt, idempotencyKey: command.idempotencyKey });
    const rejection = classifyTaskObservation(observation, snapshot, run, task);
    if (rejection) return this.rejectTaskResult(snapshot, run, task, rejection);
    const taskObservation = observation as ManagedTaskResultObservation;
    const artifactId = `managed-task-result:${run.run_id}:${run.attempt}`;
    const result = this.apply(snapshot, [
      {
        type: "managed_child_observed",
        run_id: run.run_id,
        status: "running",
        telemetry: taskObservation.telemetry,
        at: taskObservation.startedAt,
      },
      {
        type: "managed_child_result",
        run_id: run.run_id,
        task_id: task.task_id,
        artifact_id: artifactId,
        result: taskObservation.result,
        at: taskObservation.endedAt,
      },
    ]);
    if (result.operatorMessages.length > 0) {
      return this.rejectTaskResult(snapshot, run, task, taskRejectionFromMessages(result.operatorMessages.map((message) => message.code)));
    }
    const persistedTask = requiredTask(result.snapshot, task.task_id);
    if (taskObservation.result.status === "succeeded") {
      persistedTask.status = "accepted";
      persistedTask.accepted_result_artifact_id = artifactId;
      result.history.push(history("task_result_accepted", this.now(), { task_id: task.task_id, run_id: run.run_id, artifact_id: artifactId }));
    }
    resetTaskRetry(result.snapshot, run.run_id);
    return this.persistResult(snapshot.issue_id, result);
  }

  private async inspectTree(
    snapshot: IssueSnapshot,
    stage: string,
    command: Extract<ManagedStageCommand, { type: "inspect_tree" }>,
  ): Promise<IssueSnapshot> {
    const session = requiredSession(snapshot, stage, command.stageSessionId);
    const observation = await this.host.inspectTree({
      root: rootHandle(session),
      issueId: snapshot.issue_id,
      stageSessionId: session.stage_session_id,
      idempotencyKey: command.idempotencyKey,
    });
    validateSessionHandle(observation.root);
    const result = this.apply(snapshot, [{
      type: "managed_stage_reconciled",
      stage_session_id: session.stage_session_id,
      root_session_id: session.root_session_id,
      root_generation: session.generation,
      root_session_status: observation.root.sessionStatus,
      at: observation.observedAt,
    }]);
    return this.persistResult(snapshot.issue_id, result);
  }

  private rejectRootDecision(snapshot: IssueSnapshot, session: ManagedStageSession, reasonCode: string): IssueSnapshot {
    const next = structuredClone(snapshot);
    const state = mutableSupervisorState(next);
    const attempts = (state.rootDecisionRetries[session.stage_session_id] ?? 0) + 1;
    state.rootDecisionRetries[session.stage_session_id] = attempts;
    const rejection = history("root_decision_rejected", this.now(), {
      stage_session_id: session.stage_session_id,
      reason_code: reasonCode,
      retry_count: attempts,
    });
    if (attempts < this.decisionRetryAttempts) {
      this.store.appendHistoryBatchAndUpdateSnapshot(snapshot.issue_id, [rejection], next);
      return next;
    }
    const exhausted = this.apply(next, [exceptionEvent(this.now(), "managed_root_decision_retries_exhausted", "root_decision", session.stage_session_id)]);
    exhausted.history.unshift(rejection);
    return this.persistResult(snapshot.issue_id, exhausted);
  }

  private rejectTaskResult(snapshot: IssueSnapshot, run: ManagedAgentRun, task: ManagedTask, reasonCode: string): IssueSnapshot {
    const next = structuredClone(snapshot);
    const state = mutableSupervisorState(next);
    const attempts = (state.taskResultRetries[run.run_id] ?? 0) + 1;
    state.taskResultRetries[run.run_id] = attempts;
    const rejection = history("task_result_rejected", this.now(), {
      stage_session_id: run.stage_session_id,
      task_id: task.task_id,
      run_id: run.run_id,
      reason_code: reasonCode,
      retry_count: attempts,
    });
    if (attempts < task.max_attempts) {
      this.store.appendHistoryBatchAndUpdateSnapshot(snapshot.issue_id, [rejection], next);
      return next;
    }
    const exhausted = this.apply(next, [exceptionEvent(this.now(), "managed_task_result_retries_exhausted", "task_result", run.run_id)]);
    exhausted.history.unshift(rejection);
    return this.persistResult(snapshot.issue_id, exhausted);
  }

  private apply(snapshot: IssueSnapshot, events: RuntimeEvent[]) {
    return applyRuntimeEvents(snapshot, this.workflow, events, {
      managedChildTimeoutSeconds: this.managedChildTimeoutSeconds,
    });
  }

  private persistResult(issueId: string, result: ReturnType<typeof applyRuntimeEvents>): IssueSnapshot {
    this.store.appendHistoryBatchAndUpdateSnapshot(issueId, result.history, result.snapshot);
    return result.snapshot;
  }
}

function tasksForSession(snapshot: IssueSnapshot, stageSessionId: string): ManagedTask[] {
  return Object.values(snapshot.runtime_context_json.managed_tasks ?? {})
    .filter((task) => task.stage_session_id === stageSessionId)
    .sort((left, right) => left.task_id.localeCompare(right.task_id));
}

function runsForSession(snapshot: IssueSnapshot, stageSessionId: string): ManagedAgentRun[] {
  return Object.values(snapshot.runtime_context_json.agent_runs ?? {})
    .filter((run) => run.stage_session_id === stageSessionId)
    .sort((left, right) => left.run_id.localeCompare(right.run_id));
}

function isTerminalTask(status: ManagedTask["status"]): boolean {
  return status === "accepted" || status === "blocked" || status === "failed" || status === "cancelled" || status === "lost";
}

function readSupervisorState(snapshot: IssueSnapshot): ManagedSupervisorState {
  const value = snapshot.runtime_context_json.managed_supervisor;
  if (!isRecord(value)) return { rootDecisionRetries: {}, taskResultRetries: {} };
  return {
    rootDecisionRetries: numericRecord(value.rootDecisionRetries),
    taskResultRetries: numericRecord(value.taskResultRetries),
  };
}

function mutableSupervisorState(snapshot: IssueSnapshot): ManagedSupervisorState {
  const state = readSupervisorState(snapshot);
  snapshot.runtime_context_json.managed_supervisor = state;
  return state;
}

function resetRootRetry(snapshot: IssueSnapshot, stageSessionId: string): void {
  const state = mutableSupervisorState(snapshot);
  delete state.rootDecisionRetries[stageSessionId];
}

function resetTaskRetry(snapshot: IssueSnapshot, runId: string): void {
  const state = mutableSupervisorState(snapshot);
  delete state.taskResultRetries[runId];
}

function rootHandle(session: ManagedStageSession): ManagedHostSessionHandle {
  return {
    host: "pi",
    sessionId: session.root_session_id,
    sessionFile: session.root_session_file,
    sessionStatus: session.root_session_status ?? "resumable",
    executionStatus: "idle",
  };
}

function childHandle(run: ManagedAgentRun): ManagedHostChildHandle {
  return {
    host: "pi",
    sessionId: run.session_id,
    sessionFile: run.session_file,
    sessionStatus: "resumable",
    executionStatus: run.status === "queued" ? "queued" : run.status === "running" ? "running" : "idle",
    runId: run.run_id,
    taskId: run.task_id,
    parentSessionId: run.parent_run_id,
  };
}

function requiredSession(snapshot: IssueSnapshot, stage: string, stageSessionId: string): ManagedStageSession {
  const session = snapshot.runtime_context_json.stage_sessions?.[stage];
  if (!session || session.stage_session_id !== stageSessionId) throw new Error(`Managed stage session ${stageSessionId} not found`);
  return session;
}

function requiredTask(snapshot: IssueSnapshot, taskId: string): ManagedTask {
  const task = snapshot.runtime_context_json.managed_tasks?.[taskId];
  if (!task) throw new Error(`Managed task ${taskId} not found`);
  return task;
}

function requiredRun(snapshot: IssueSnapshot, runId: string): ManagedAgentRun {
  const run = snapshot.runtime_context_json.agent_runs?.[runId];
  if (!run) throw new Error(`Managed run ${runId} not found`);
  return run;
}

function profilesForTasks(workflow: WorkflowDefinition, tasks: ManagedTask[]) {
  const profiles = workflow.agent_profiles ?? {};
  return Object.fromEntries([...new Set(tasks.map((task) => task.profile))].map((name) => {
    const profile = profiles[name];
    if (!profile) throw new Error(`Managed profile ${name} not found`);
    return [name, profile];
  }));
}

function validateChildHandles(handles: ManagedHostChildHandle[], tasks: ManagedTask[], session: ManagedStageSession): void {
  const expected = tasks.map((task) => task.task_id).sort();
  const actual = handles.map((handle) => handle.taskId).sort();
  if (new Set(actual).size !== actual.length || JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error("Managed host returned children that do not exactly match the fork request");
  }
  for (const handle of handles) {
    validateSessionHandle(handle);
    if (handle.parentSessionId !== session.root_session_id || !handle.runId) throw new Error("Managed child identity is invalid");
  }
}

function validateSessionHandle(handle: ManagedHostSessionHandle): void {
  if (!isRecord(handle) || !boundedString(handle.sessionId, 1_000) || !boundedString(handle.sessionFile, 4_000)) {
    throw new Error("Managed host session handle is invalid");
  }
}

function classifyRootObservation(
  observation: ManagedHostTurnObservation | undefined,
  snapshot: IssueSnapshot,
  session: ManagedStageSession,
  workflow: WorkflowDefinition,
  workflowDigest: string,
): string | undefined {
  if (observation === undefined || observation === null) return "managed_root_decision_missing";
  if (!isRecord(observation) || !("decision" in observation) || !isRecord(observation.decision)) return "managed_root_decision_schema_invalid";
  try {
    validateArtifactPayload({
      ...observation.decision,
      workflow_digest: workflowDigest,
      root_role_digest: session.root_role_digest,
    }, workflow);
  } catch {
    return "managed_root_decision_schema_invalid";
  }
  const decision = observation.decision as unknown as RootDecision;
  if (observation.sessionId !== session.root_session_id || decision.issue_number !== issueNumberOf(snapshot) || decision.stage !== session.stage || decision.stage_session_id !== session.stage_session_id) {
    return "managed_root_decision_identity_invalid";
  }
  if (decision.artifact_kind !== "root_decision" || decision.schema_version !== "1.0" || !Number.isInteger(decision.decision_round) || typeof decision.kind !== "string") {
    return "managed_root_decision_schema_invalid";
  }
  return undefined;
}

function classifyTaskObservation(
  observation: ManagedHostTurnObservation | undefined,
  snapshot: IssueSnapshot,
  run: ManagedAgentRun,
  task: ManagedTask,
): string | undefined {
  if (observation === undefined || observation === null) return "managed_task_result_missing";
  if (!isRecord(observation) || !("result" in observation) || !isRecord(observation.result)) return "managed_task_result_schema_invalid";
  const result = observation.result as unknown as TaskResult;
  if (observation.sessionId !== run.session_id || observation.runId !== run.run_id || result.issue_number !== issueNumberOf(snapshot) || result.stage !== task.stage || result.stage_session_id !== task.stage_session_id || result.task_id !== task.task_id || result.run_id !== run.run_id || result.profile !== task.profile) {
    return "managed_task_result_identity_invalid";
  }
  if (result.artifact_kind !== "task_result" || result.schema_version !== "1.0" || typeof result.status !== "string") {
    return "managed_task_result_schema_invalid";
  }
  return undefined;
}

function rootRejectionFromMessages(codes: string[]): string {
  return codes.some((code) => code.includes("identity") || code.includes("revision"))
    ? "managed_root_decision_identity_invalid"
    : codes.some((code) => code.includes("invalid_decision"))
      ? "managed_root_decision_semantic_invalid"
      : "managed_root_decision_schema_invalid";
}

function taskRejectionFromMessages(codes: string[]): string {
  return codes.some((code) => code.includes("identity") || code.includes("revision"))
    ? "managed_task_result_identity_invalid"
    : codes.some((code) => code.includes("invalid_result") || code.includes("invalid_child_state"))
      ? "managed_task_result_semantic_invalid"
      : "managed_task_result_schema_invalid";
}

function exceptionEvent(at: string, category: string, artifactKind: string, identity: string, retryable = true): RuntimeEvent {
  return {
    type: "exception_raised",
    at,
    category,
    severity: retryable ? "retryable" : "blocked",
    retryable,
    summary: category,
    artifact_kind: artifactKind,
    dedupe_key: `${category}:${identity}`,
  };
}

function issueNumberOf(snapshot: IssueSnapshot): number {
  const packet = snapshot.runtime_context_json.issue_packet;
  if (isRecord(packet) && Number.isInteger(packet.issue_number)) return Number(packet.issue_number);
  const value = Number(snapshot.issue_id.split(":").at(-1));
  if (!Number.isInteger(value)) throw new Error(`Issue id ${snapshot.issue_id} has no numeric issue number`);
  return value;
}

function history(eventType: string, at: string, payload: Record<string, unknown>): HistoryEntry {
  return { event_type: eventType, payload, created_at: at };
}

function boundedPrompt(value: string): string {
  if (!boundedString(value, 20_000)) throw new Error("Managed prompt must be a non-empty bounded string");
  return value;
}

function boundedCode(value: string): string {
  if (!boundedString(value, 128) || !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(value)) throw new Error("Managed reason must be a bounded code");
  return value;
}

function validateDigest(value: string | undefined, name: string): asserts value is string {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/i.test(value)) throw new Error(`${name} must be a sha256 digest`);
}

function validateExactDigestMap(value: Record<string, string>, requiredKeys: string[], name: string): void {
  const expected = [...requiredKeys];
  const actual = Object.keys(value).sort();
  for (const key of expected) validateDigest(value[key], `${name}.${key}`);
  const extra = actual.filter((key) => !expected.includes(key));
  if (extra.length > 0) throw new Error(`${name}.${extra[0]} is not declared by the workflow`);
}

function positiveInteger(value: number, name: string): void {
  if (!Number.isInteger(value) || value <= 0) throw new Error(`${name} must be a positive integer`);
}

function numericRecord(value: unknown): Record<string, number> {
  if (!isRecord(value)) return {};
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, number] => Number.isInteger(entry[1]) && Number(entry[1]) >= 0));
}

function boundedString(value: unknown, maxLength: number): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= maxLength;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
