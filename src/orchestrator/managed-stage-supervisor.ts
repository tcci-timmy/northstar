import type {
  ManagedAgentHostAdapter,
  ManagedHostChildHandle,
  ManagedHostSessionHandle,
  ManagedHostTurnObservation,
  ManagedRootDecisionObservation,
  ManagedTaskResultObservation,
} from "../adapters/host/managed-agent.ts";
import { applyRoleSkillsToPrompt } from "../adapters/host/skill-loader.ts";
import { resolveWorkspaceDirectory } from "../adapters/host/workspace-directory.ts";
import { validateArtifactPayload } from "../runtime/artifacts.ts";
import { evaluateManagedStageBarrier, readyManagedTaskIds } from "../runtime/managed-stage-policy.ts";
import { applyRuntimeEvents, createOwnerLease, type RuntimeEvent } from "../runtime/state-machine.ts";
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
  | { type: "replace_root"; stageSessionId: string; replacementGeneration: number; reason: "session_missing" | "session_corrupt"; idempotencyKey: string }
  | { type: "fork_children"; stageSessionId: string; taskIds: string[]; idempotencyKey: string }
  | { type: "run_child_batch"; stageSessionId: string; runs: Array<{ runId: string; taskId: string }>; idempotencyKey: string }
  | { type: "resume_child"; stageSessionId: string; runId: string; taskId: string; idempotencyKey: string }
  | { type: "replace_child"; stageSessionId: string; runId: string; taskId: string; replacementRunId: string; idempotencyKey: string }
  | { type: "inspect_tree"; stageSessionId: string; idempotencyKey: string }
  | { type: "none" };

interface ManagedSupervisorState {
  rootDecisionRetries: Record<string, number>;
  rootDecisionRejections: Record<string, string[]>;
  taskResultRetries: Record<string, number>;
  taskResultRejections: Record<string, string[]>;
}

export function nextManagedStageCommand(input: {
  snapshot: IssueSnapshot;
  stage: string;
  role: ManagedStageRolePolicy;
  availableChildSlots: number;
}): ManagedStageCommand {
  const session = input.snapshot.runtime_context_json.stage_sessions?.[input.stage];
  if (!session) {
    const rootEpoch = managedRootEpoch(input.snapshot);
    return {
      type: "create_root",
      issueId: input.snapshot.issue_id,
      stage: input.stage,
      roleName: input.role.roleName,
      idempotencyKey: `managed-root:${input.snapshot.issue_id}:${input.stage}:${rootEpoch}`,
    };
  }

  if ((session.status === "suspended" || session.status === "lost") && session.resume_requested) {
    if (session.root_session_status === "resumable") {
      return {
        type: "resume_root",
        stageSessionId: session.stage_session_id,
        idempotencyKey: `managed-root-resume:${session.stage_session_id}:${session.generation}:${session.decision_round + 1}`,
      };
    }
    if (session.root_session_status === "missing" || session.root_session_status === "corrupt") {
      const reason = session.root_session_status === "missing" ? "session_missing" : "session_corrupt";
      return {
        type: "replace_root",
        stageSessionId: session.stage_session_id,
        replacementGeneration: session.generation + 1,
        reason,
        idempotencyKey: `managed-root-replace:${session.stage_session_id}:${session.generation + 1}:${reason}`,
      };
    }
    return {
      type: "inspect_tree",
      stageSessionId: session.stage_session_id,
      idempotencyKey: `managed-tree-inspect:${session.stage_session_id}:${session.generation}`,
    };
  }

  const supervisor = readSupervisorState(input.snapshot);
  const pendingCorrections = isRecord(input.snapshot.runtime_context_json.managed_pending_corrections)
    ? input.snapshot.runtime_context_json.managed_pending_corrections
    : {};
  const pendingRun = runsForSession(input.snapshot, session.stage_session_id)
    .find((run) => isRecord(pendingCorrections[run.run_id]));
  if (pendingRun) {
    const pendingCorrection = pendingCorrections[pendingRun.run_id];
    if (isRecord(pendingCorrection) && pendingCorrection.mode === "replace") {
      const replacementRunId = `run:${pendingRun.task_id}:${pendingRun.attempt + 1}`;
      return {
        type: "replace_child",
        stageSessionId: session.stage_session_id,
        runId: pendingRun.run_id,
        taskId: pendingRun.task_id,
        replacementRunId,
        idempotencyKey: `managed-child-replace:${pendingRun.run_id}:${pendingRun.attempt + 1}`,
      };
    }
    return {
      type: "resume_child",
      stageSessionId: session.stage_session_id,
      runId: pendingRun.run_id,
      taskId: pendingRun.task_id,
      idempotencyKey: `managed-child-correction:${pendingRun.run_id}:${pendingRun.attempt}`,
    };
  }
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

  const queuedRuns = runs.filter((run) => run.status === "queued").slice(0, Math.max(0, input.availableChildSlots));
  if (queuedRuns.length > 0) {
    return {
      type: "run_child_batch",
      stageSessionId: session.stage_session_id,
      runs: queuedRuns.map((run) => ({ runId: run.run_id, taskId: run.task_id })),
      idempotencyKey: `managed-child-batch:${session.stage_session_id}:${queuedRuns.map((run) => `${run.run_id}:${run.attempt}`).join(",")}`,
    };
  }

  const blockedDependency = tasks.some((task) => (
    !isTerminalTask(task.status) && task.depends_on.some((dependencyId) => {
      const dependency = tasks.find((candidate) => candidate.task_id === dependencyId);
      return dependency !== undefined && ["blocked", "failed", "cancelled", "lost"].includes(dependency.status);
    })
  ));
  if (blockedDependency) {
    return {
      type: "run_root_turn",
      stageSessionId: session.stage_session_id,
      idempotencyKey: `managed-root-turn:${session.stage_session_id}:${session.decision_round + 1}`,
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
  private readonly leaseTimeoutSeconds: number;
  private readonly maxActiveRoots: number;
  private readonly workflowDigest: string;
  private readonly rootRoleDigests: Record<string, string>;
  private readonly profileDigests: Record<string, string>;
  private readonly workingDirectory: string;
  private readonly rootPrompt: (stage: string, role: RoleDefinition, snapshot: IssueSnapshot, stageWorkspacePath: string) => string;
  private readonly rootCorrectionPrompt: string;
  private readonly childPrompt: (task: ManagedTask, snapshot: IssueSnapshot) => string;
  private readonly childCorrectionPrompt: (task: ManagedTask, snapshot: IssueSnapshot) => string;
  private readonly decisionRetryAttempts: number;
  private pendingRootCreations = 0;

  constructor(input: {
    store: SqliteControlPlaneStore;
    host: ManagedAgentHostAdapter;
    workflow: WorkflowDefinition;
    now: () => string;
    managedChildTimeoutSeconds: number;
    leaseTimeoutSeconds: number;
    maxActiveRoots: number;
    workflowDigest: string;
    rootRoleDigests: Record<string, string>;
    profileDigests: Record<string, string>;
    workingDirectory: string;
    rootPrompt: string | ((stage: string, role: RoleDefinition, snapshot: IssueSnapshot, stageWorkspacePath: string) => string);
    rootCorrectionPrompt: string;
    childPrompt: (task: ManagedTask, snapshot: IssueSnapshot) => string;
    childCorrectionPrompt: (task: ManagedTask, snapshot: IssueSnapshot) => string;
    decisionRetryAttempts: number;
  }) {
    positiveInteger(input.managedChildTimeoutSeconds, "managedChildTimeoutSeconds");
    positiveInteger(input.leaseTimeoutSeconds, "leaseTimeoutSeconds");
    positiveInteger(input.maxActiveRoots, "maxActiveRoots");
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
    if (!input.host.prepareRoot || !input.host.activateRoot) {
      throw new Error("MANAGED_AGENT_TWO_PHASE_ROOT_REQUIRED");
    }
    if (typeof input.rootPrompt === "string") boundedPrompt(input.rootPrompt);
    boundedPrompt(input.rootCorrectionPrompt);
    this.store = input.store;
    this.host = input.host;
    this.workflow = input.workflow;
    this.now = input.now;
    this.managedChildTimeoutSeconds = input.managedChildTimeoutSeconds;
    this.leaseTimeoutSeconds = input.leaseTimeoutSeconds;
    this.maxActiveRoots = input.maxActiveRoots;
    this.workflowDigest = input.workflowDigest;
    this.rootRoleDigests = { ...input.rootRoleDigests };
    this.profileDigests = { ...input.profileDigests };
    this.workingDirectory = input.workingDirectory;
    this.rootPrompt = typeof input.rootPrompt === "string" ? () => input.rootPrompt as string : input.rootPrompt;
    this.rootCorrectionPrompt = input.rootCorrectionPrompt;
    this.childPrompt = input.childPrompt;
    this.childCorrectionPrompt = input.childCorrectionPrompt;
    this.decisionRetryAttempts = input.decisionRetryAttempts;
  }

  async reconcile(issueId: string): Promise<IssueSnapshot> {
    const snapshot = this.store.getIssue(issueId);
    // Intake creates a ready snapshot before the first runtime event establishes the cursor.
    // Treat that snapshot as being at the workflow's first stage so managed work can start.
    const stage = snapshot.runtime_context_json.stage_cursor ?? Object.keys(this.workflow.stages)[0];
    if (!stage) return snapshot;
    const stageDefinition = this.workflow.stages[stage];
    if (stageDefinition?.lifecycle_state === "verified" || stageDefinition?.lifecycle_state === "completed") return snapshot;
    const role = stageDefinition && this.workflow.roles[stageDefinition.role];
    if (!stageDefinition || !role || role.run_mode !== "managed_root" || !role.delegation) return snapshot;
    const activeRuns = runsForSession(snapshot, snapshot.runtime_context_json.stage_sessions?.[stage]?.stage_session_id ?? "")
      .filter((run) => run.status === "running" || run.status === "cancelling").length;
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
    if (command.type === "create_root") {
      const activeRoots = this.store.listActiveIssues().filter(hasActiveManagedRoot).length;
      if (activeRoots + this.pendingRootCreations >= this.maxActiveRoots) return snapshot;
      this.pendingRootCreations += 1;
    }

    try {
      const planned = this.persistPlanned(snapshot, command);
      switch (command.type) {
        case "create_root":
          return await this.createRoot(planned, stage, role, command);
        case "run_root_turn":
          return await this.runRootTurn(planned, stage, command, false);
        case "resume_root":
          return await this.runRootTurn(planned, stage, command, true);
        case "replace_root":
          return await this.replaceRoot(planned, stage, role, command);
        case "fork_children":
          return await this.forkChildren(planned, stage, role, command);
        case "run_child_batch":
          return await this.runChildBatch(planned, command);
        case "resume_child":
          return await this.runChildTurn(planned, command, true);
        case "replace_child":
          return await this.replaceChild(planned, command);
        case "inspect_tree":
          return await this.inspectTree(planned, stage, command);
      }
    } finally {
      if (command.type === "create_root") this.pendingRootCreations -= 1;
    }
  }

  async cancel(issueId: string, reason: string): Promise<IssueSnapshot> {
    const snapshot = this.store.getIssue(issueId);
    const stage = snapshot.runtime_context_json.stage_cursor;
    const session = stage ? snapshot.runtime_context_json.stage_sessions?.[stage] : undefined;
    if (!stage || !session) return snapshot;
    if (managedCancellationCompleted(snapshot, session.stage_session_id)) return snapshot;
    const idempotencyKey = `managed-tree-abort:${session.stage_session_id}:${session.generation}`;
    const reasonCode = boundedCode(reason);
    const cancelled = this.apply(snapshot, [{
      type: "managed_stage_cancel_requested",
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
    const abortedRuns = validateAbortedChildren(planned, session, observation.children);
    const result = this.apply(planned, [
      ...abortedRuns.map(({ run, task }) => ({
        type: "managed_stage_cancelled" as const,
        stage_session_id: session.stage_session_id,
        root_session_id: session.root_session_id,
        root_generation: session.generation,
        task_id: task.task_id,
        run_id: run.run_id,
        at: observation.observedAt,
      })),
      {
        type: "managed_stage_cancelled",
        stage_session_id: session.stage_session_id,
        root_session_id: session.root_session_id,
        root_generation: session.generation,
        at: observation.observedAt,
      },
      {
        type: "managed_stage_reconciled",
        stage_session_id: session.stage_session_id,
        root_session_id: session.root_session_id,
        root_generation: session.generation,
        root_session_status: observation.root.sessionStatus,
        at: observation.observedAt,
      },
    ]);
    if (result.operatorMessages.length > 0) {
      throw new Error(result.operatorMessages.map((message) => `${message.code}: ${message.message}`).join("; "));
    }
    result.history.push(history("stage_tree_cancelled", observation.observedAt, {
      stage_session_id: session.stage_session_id,
      root_session_id: session.root_session_id,
      cancelled_run_ids: abortedRuns.map(({ run }) => run.run_id).sort(),
    }));
    return this.persistResult(issueId, result);
  }

  private persistPlanned(snapshot: IssueSnapshot, command: Exclude<ManagedStageCommand, { type: "none" }>): IssueSnapshot {
    const planned = history("managed_command_planned", this.now(), {
      command_type: command.type,
      idempotency_key: command.idempotencyKey,
      ...(command.type === "create_root" ? { stage: command.stage } : { stage_session_id: command.stageSessionId }),
      ...(command.type === "fork_children" ? { task_ids: command.taskIds } : {}),
      ...(command.type === "run_child_batch" ? { run_ids: command.runs.map((run) => run.runId), task_ids: command.runs.map((run) => run.taskId) } : {}),
      ...(command.type === "resume_child" ? { task_id: command.taskId, run_id: command.runId } : {}),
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
    const rootGeneration = managedRootEpoch(snapshot);
    const stageSessionId = `stage:${snapshot.issue_id}:${stage}:${rootGeneration}`;
    const stageWorkspacePath = await this.stageWorkspacePath(stageSessionId);
    const rootPrompt = applyRoleSkillsToPrompt(
      rootPromptForSnapshot(this.rootPrompt(stage, role, snapshot, stageWorkspacePath), snapshot, stage, role, this.workflow, stageWorkspacePath),
      role.load_skills,
    ).prompt;
    const createInput = {
      issueId: snapshot.issue_id,
      issueNumber,
      stage,
      stageSessionId,
      roleName: command.roleName,
      model: role.model ?? role.agent,
      tools: [],
      loadSkills: [],
      workingDirectory: stageWorkspacePath,
      prompt: rootPrompt,
      idempotencyKey: command.idempotencyKey,
    };
    const handle = await this.host.prepareRoot(createInput);
    validateSessionHandle(handle);
    const rootRoleDigest = this.rootRoleDigests[command.roleName];
    validateDigest(rootRoleDigest, `rootRoleDigests.${command.roleName}`);
    const at = this.now();
    const result = this.apply(snapshot, [
      {
        type: "claim_owner_lease",
        lease: createOwnerLease({
          lease_id: `managed-lease:${stageSessionId}:${rootGeneration}`,
          root_session_id: handle.sessionId,
          role: command.roleName,
          generation: rootGeneration,
          now: at,
          ttl_seconds: this.leaseTimeoutSeconds,
        }),
      },
      {
        type: "managed_stage_root_created",
        stage,
        stage_session_id: stageSessionId,
        root_session_id: handle.sessionId,
        root_generation: rootGeneration,
        session_file: handle.sessionFile,
        workflow_id: this.workflow.id,
        workflow_version: this.workflow.version,
        workflow_digest: this.workflowDigest,
        root_role_digest: rootRoleDigest,
        at,
      },
    ]);
    if (result.operatorMessages.length > 0) {
      throw new Error(result.operatorMessages.map((message) => `${message.code}: ${message.message}`).join("; "));
    }
    const persisted = this.persistResult(snapshot.issue_id, result);
    const activated = await this.host.activateRoot({
      root: handle,
      idempotencyKey: command.idempotencyKey,
    });
    validateSessionHandle(activated);
    if (activated.sessionId !== handle.sessionId || activated.sessionFile !== handle.sessionFile) {
      throw new Error("Managed root activation changed the reserved session identity");
    }
    return persisted;
  }

  private async runRootTurn(
    snapshot: IssueSnapshot,
    stage: string,
    command: Extract<ManagedStageCommand, { type: "run_root_turn" | "resume_root" }>,
    correction: boolean,
  ): Promise<IssueSnapshot> {
    let session = requiredSession(snapshot, stage, command.stageSessionId);
    if (correction && session.status === "suspended") {
      const at = this.now();
      const resumed = this.apply(snapshot, [
        {
          type: "managed_stage_root_resumed",
          stage_session_id: session.stage_session_id,
          root_session_id: session.root_session_id,
          root_generation: session.generation,
          at,
        },
        {
          type: "claim_owner_lease",
          lease: createOwnerLease({
            lease_id: `managed-lease:${session.stage_session_id}:${session.generation}:resume`,
            root_session_id: session.root_session_id,
            role: session.role_name,
            generation: session.generation,
            now: at,
            ttl_seconds: this.leaseTimeoutSeconds,
          }),
        },
      ]);
      if (resumed.operatorMessages.length > 0) {
        throw new Error(resumed.operatorMessages.map((message) => `${message.code}: ${message.message}`).join("; "));
      }
      snapshot = this.persistResult(snapshot.issue_id, resumed);
      session = requiredSession(snapshot, stage, command.stageSessionId);
    }
    const role = this.workflow.roles[session.role_name];
    if (!role) throw new Error(`Managed root role ${session.role_name} not found`);
    const stageWorkspacePath = await this.stageWorkspacePath(session.stage_session_id);
    const observation = correction
      ? await this.resumeWithCompaction({
          session: rootHandle(session),
          prompt: rootCorrectionPromptFor(
            this.rootCorrectionPrompt,
            snapshot,
            session,
            readSupervisorState(snapshot),
            this.workflow,
            role,
            stageWorkspacePath,
          ),
          expectedArtifactKind: "root_decision",
          idempotencyKey: command.idempotencyKey,
        }, role.session_policy?.compact_before_replace === true, JSON.stringify(managedCorrectionFeedback(snapshot)))
      : await this.host.runRootTurn({
          root: rootHandle(session),
          prompt: rootPromptForSnapshot(
            this.rootPrompt(stage, role, snapshot, stageWorkspacePath),
            snapshot,
            stage,
            role,
            this.workflow,
            stageWorkspacePath,
          ),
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
      task_workspace_path: stageWorkspacePath,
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
      return this.rejectRootDecision(snapshot, session, rootRejectionFromMessages(result.operatorMessages.map((message) => `${message.code}:${message.message}`)));
    }
    if (rootObservation.decision.kind === "pass") {
      const acceptedEvidence = acceptedEvidenceForSession(result.snapshot, session.stage_session_id);
      const barrier = evaluateManagedStageBarrier({
        tasks: Object.fromEntries(tasksForSession(result.snapshot, session.stage_session_id).map((task) => [task.task_id, task])),
        runs: Object.fromEntries(runsForSession(result.snapshot, session.stage_session_id).map((run) => [run.run_id, run])),
        rootDecision: rootObservation.decision,
        evidenceIds: acceptedEvidence,
        delegationPolicy: this.workflow.roles[session.role_name]?.delegation,
      });
      if (barrier.status !== "accept_stage_artifact") {
        return this.rejectRootDecision(snapshot, session, barrier.reasons);
      }
      const completion = barrier.transition === "advance"
        ? this.apply(result.snapshot, [{
            type: "managed_stage_completed",
            stage_session_id: session.stage_session_id,
            root_session_id: session.root_session_id,
            root_generation: session.generation,
            transition: barrier.transition,
            at: this.now(),
          }])
        : this.apply(result.snapshot, [{
            type: "exception_raised",
            at: this.now(),
            category: `managed_stage_${barrier.transition}`,
            severity: barrier.transition === "fail" ? "terminal" : barrier.transition === "block" ? "blocked" : "retryable",
            retryable: barrier.transition === "retry" || barrier.transition === "return",
            summary: rootObservation.decision.stage_artifact.summary,
            artifact_kind: rootObservation.decision.stage_artifact.artifact_kind,
            status: rootObservation.decision.stage_artifact.status,
            dedupe_key: `managed-stage:${session.stage_session_id}:${rootObservation.decision.decision_id}`,
            payload: {
              transition: barrier.transition,
              failure_owner: rootObservation.decision.stage_artifact.failure_owner,
              evidence_refs: [...rootObservation.decision.stage_artifact.evidence_refs],
              stage_artifact: structuredClone(rootObservation.decision.stage_artifact),
            },
          }]);
      if (completion.operatorMessages.length > 0) {
        return this.rejectRootDecision(snapshot, session, rootRejectionFromMessages(completion.operatorMessages.map((message) => message.code)));
      }
      result.snapshot = completion.snapshot;
      result.history.push(...completion.history);
      result.effects.push(...completion.effects);
    }
    resetRootRetry(result.snapshot, session.stage_session_id);
    return this.persistResult(snapshot.issue_id, result);
  }

  private async replaceRoot(
    snapshot: IssueSnapshot,
    stage: string,
    role: RoleDefinition,
    command: Extract<ManagedStageCommand, { type: "replace_root" }>,
  ): Promise<IssueSnapshot> {
    const session = requiredSession(snapshot, stage, command.stageSessionId);
    const stageWorkspacePath = await this.stageWorkspacePath(session.stage_session_id);
    const prompt = applyRoleSkillsToPrompt(boundedPrompt([
      rootPromptForSnapshot(
        this.rootPrompt(stage, role, snapshot, stageWorkspacePath),
        snapshot,
        stage,
        role,
        this.workflow,
        stageWorkspacePath,
      ),
      "Bounded replacement handoff:",
      JSON.stringify(managedCorrectionFeedback(snapshot)),
    ].join("\n\n")), role.load_skills).prompt;
    const handle = await this.host.prepareRoot!({
      issueId: snapshot.issue_id,
      issueNumber: issueNumberOf(snapshot),
      stage,
      stageSessionId: session.stage_session_id,
      roleName: session.role_name,
      model: role.model ?? role.agent,
      tools: [],
      loadSkills: [],
      workingDirectory: stageWorkspacePath,
      prompt,
      idempotencyKey: command.idempotencyKey,
    });
    validateSessionHandle(handle);
    if (handle.sessionId === session.root_session_id) {
      throw new Error("Managed root replacement must reserve a new session identity");
    }
    const at = this.now();
    const replaced = this.apply(snapshot, [
      {
        type: "managed_stage_root_replaced",
        stage_session_id: session.stage_session_id,
        root_session_id: session.root_session_id,
        root_generation: session.generation,
        replacement_root_session_id: handle.sessionId,
        replacement_session_file: handle.sessionFile,
        replacement_root_generation: command.replacementGeneration,
        reason: command.reason,
        at,
      },
      {
        type: "claim_owner_lease",
        lease: createOwnerLease({
          lease_id: `managed-lease:${session.stage_session_id}:${command.replacementGeneration}`,
          root_session_id: handle.sessionId,
          role: session.role_name,
          generation: command.replacementGeneration,
          now: at,
          ttl_seconds: this.leaseTimeoutSeconds,
        }),
      },
    ]);
    if (replaced.operatorMessages.length > 0) {
      throw new Error(replaced.operatorMessages.map((message) => `${message.code}: ${message.message}`).join("; "));
    }
    const persisted = this.persistResult(snapshot.issue_id, replaced);
    const activated = await this.host.activateRoot!({ root: handle, idempotencyKey: command.idempotencyKey });
    validateSessionHandle(activated);
    if (activated.sessionId !== handle.sessionId || activated.sessionFile !== handle.sessionFile) {
      throw new Error("Managed replacement activation changed the reserved session identity");
    }
    return persisted;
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

  private async runChildBatch(
    snapshot: IssueSnapshot,
    command: Extract<ManagedStageCommand, { type: "run_child_batch" }>,
  ): Promise<IssueSnapshot> {
    const bindings = command.runs.map(({ runId, taskId }) => {
      const run = requiredRun(snapshot, runId);
      const task = requiredTask(snapshot, taskId);
      if (run.task_id !== task.task_id || run.stage_session_id !== command.stageSessionId) {
        throw new Error(`Managed child batch binding is invalid for ${runId}`);
      }
      return { run, task };
    });
    const started = this.apply(snapshot, bindings.map(({ run }) => ({
      type: "managed_child_observed",
      run_id: run.run_id,
      status: "running",
      at: this.now(),
    })));
    if (started.operatorMessages.length > 0) {
      throw new Error(started.operatorMessages.map((message) => `${message.code}: ${message.message}`).join("; "));
    }
    let current = this.persistResult(snapshot.issue_id, started);
    const observations = await Promise.allSettled(bindings.map(async ({ run, task }) => {
      const child = childHandle(run);
      return await this.host.runChildTurn({
        child,
        prompt: boundedPrompt(this.childPrompt(task, current)),
        idempotencyKey: `${command.idempotencyKey}:${run.run_id}`,
      });
    }));
    for (let index = 0; index < bindings.length; index += 1) {
      const binding = bindings[index];
      const settled = observations[index];
      current = this.store.getIssue(snapshot.issue_id);
      const run = requiredRun(current, binding.run.run_id);
      const task = requiredTask(current, binding.task.task_id);
      if (settled.status === "rejected") {
        current = this.rejectTaskResult(current, run, task, "managed_task_host_turn_failed");
        continue;
      }
      const rejection = classifyTaskObservation(settled.value, current, run, task);
      current = rejection
        ? this.rejectTaskResult(current, run, task, rejection)
        : this.acceptTaskObservation(current, run, task, settled.value);
    }
    return current;
  }

  private async runChildTurn(
    snapshot: IssueSnapshot,
    command: Extract<ManagedStageCommand, { type: "resume_child" }>,
    correction: boolean,
  ): Promise<IssueSnapshot> {
    const run = requiredRun(snapshot, command.runId);
    const task = requiredTask(snapshot, command.taskId);
    const child = childHandle(run);
    const prompt = boundedPrompt(correction
      ? childCorrectionPromptFor(
          this.childCorrectionPrompt(task, snapshot),
          snapshot,
          run,
          task,
          readSupervisorState(snapshot),
        )
      : this.childPrompt(task, snapshot));
    const observation = correction
      ? await this.resumeWithCompaction(
          { session: child, prompt, expectedArtifactKind: "task_result", idempotencyKey: command.idempotencyKey },
          this.workflow.roles[this.workflow.stages[task.stage]?.role ?? ""]?.session_policy?.compact_before_replace === true,
          JSON.stringify(managedCorrectionFeedback(snapshot)),
        )
      : await this.host.runChildTurn({ child, prompt, idempotencyKey: command.idempotencyKey });
    const rejection = classifyTaskObservation(observation, snapshot, run, task);
    if (rejection) return this.rejectTaskResult(snapshot, run, task, rejection);
    return this.acceptTaskObservation(snapshot, run, task, observation as ManagedTaskResultObservation);
  }

  private async replaceChild(
    snapshot: IssueSnapshot,
    command: Extract<ManagedStageCommand, { type: "replace_child" }>,
  ): Promise<IssueSnapshot> {
    const run = requiredRun(snapshot, command.runId);
    const task = requiredTask(snapshot, command.taskId);
    const session = requiredSession(snapshot, task.stage, command.stageSessionId);
    if (run.task_id !== task.task_id || run.stage_session_id !== session.stage_session_id || task.status !== "ready" || run.status !== "lost") {
      throw new Error("Managed child replacement is not ready for a new session");
    }
    const handles = await this.host.forkChildren({
      root: rootHandle(session),
      tasks: [task],
      profiles: profilesForTasks(this.workflow, [task]),
      maxParallel: 1,
      replacementRunIds: { [task.task_id]: command.replacementRunId },
      idempotencyKey: command.idempotencyKey,
    });
    validateChildHandles(handles, [task], session);
    const handle = handles[0];
    if (handle.runId !== command.replacementRunId) {
      throw new Error("Managed child replacement returned an unexpected run identity");
    }
    const result = this.apply(snapshot, [{
      type: "managed_child_spawned",
      task_id: handle.taskId,
      run_id: handle.runId,
      replaces_run_id: run.run_id,
      parent_run_id: session.root_session_id,
      session_id: handle.sessionId,
      session_file: handle.sessionFile,
      workflow_digest: this.workflowDigest,
      profile_digest: task.profile_digest,
      at: this.now(),
    }]);
    return this.persistResult(snapshot.issue_id, result);
  }

  private async resumeWithCompaction(
    input: Parameters<ManagedAgentHostAdapter["resumeSession"]>[0],
    compactBeforeReplace: boolean,
    summary: string,
  ): Promise<ManagedHostTurnObservation> {
    try {
      return await this.host.resumeSession(input);
    } catch (error) {
      if (!compactBeforeReplace || !this.host.compactSession || !isCompactionRequired(error)) throw error;
      await this.host.compactSession({
        session: input.session,
        summary: boundedPrompt([
          "Resume the managed correction session from this bounded handoff.",
          JSON.stringify({ feedback: summary, expected_artifact_kind: input.expectedArtifactKind }),
        ].join("\n\n")),
        idempotencyKey: `${input.idempotencyKey}:compact`,
      });
      return await this.host.resumeSession(input);
    }
  }

  private acceptTaskObservation(
    snapshot: IssueSnapshot,
    run: ManagedAgentRun,
    task: ManagedTask,
    taskObservation: ManagedTaskResultObservation,
  ): IssueSnapshot {
    const artifactId = `managed-task-result:${run.run_id}:${run.attempt}`;
    const result = this.apply(snapshot, [
      {
        type: "managed_child_result",
        run_id: run.run_id,
        task_id: task.task_id,
        artifact_id: artifactId,
        result: taskObservation.result,
        telemetry: taskObservation.telemetry,
        at: taskObservation.endedAt,
      },
      ...(taskObservation.result.status === "succeeded" ? [{
        type: "managed_task_result_accepted" as const,
        stage_session_id: task.stage_session_id,
        run_id: run.run_id,
        task_id: task.task_id,
        artifact_id: artifactId,
        at: taskObservation.endedAt,
      }] : []),
    ]);
    if (result.operatorMessages.length > 0) {
      return this.rejectTaskResult(snapshot, run, task, taskRejectionFromMessages(result.operatorMessages.map((message) => message.code)));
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

  private rejectRootDecision(snapshot: IssueSnapshot, session: ManagedStageSession, reasonCodes: string | string[]): IssueSnapshot {
    const next = structuredClone(snapshot);
    const state = mutableSupervisorState(next);
    const attempts = (state.rootDecisionRetries[session.stage_session_id] ?? 0) + 1;
    const reasons = normalizedReasonCodes(reasonCodes, "managed_root_decision_semantic_invalid");
    state.rootDecisionRetries[session.stage_session_id] = attempts;
    state.rootDecisionRejections[session.stage_session_id] = reasons;
    const rejection = history("root_decision_rejected", this.now(), {
      stage_session_id: session.stage_session_id,
      reason_code: reasons[0],
      reason_codes: reasons,
      retry_count: attempts,
    });
    if (attempts < this.decisionRetryAttempts) {
      this.store.appendHistoryBatchAndUpdateSnapshot(snapshot.issue_id, [rejection], next);
      return next;
    }
    const exhausted = this.apply(next, [exceptionEvent(this.now(), "MANAGED_ROOT_DECISION_RETRIES_EXHAUSTED", "root_decision", session.stage_session_id)]);
    exhausted.history.unshift(rejection);
    return this.persistResult(snapshot.issue_id, exhausted);
  }

  private rejectTaskResult(snapshot: IssueSnapshot, run: ManagedAgentRun, task: ManagedTask, reasonCode: string): IssueSnapshot {
    const next = structuredClone(snapshot);
    const state = mutableSupervisorState(next);
    const attempts = (state.taskResultRetries[run.run_id] ?? 0) + 1;
    state.taskResultRetries[run.run_id] = attempts;
    state.taskResultRejections[run.run_id] = [boundedCode(reasonCode)];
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

  private stageWorkspacePath(stageSessionId: string): Promise<string> {
    return resolveWorkspaceDirectory(`agent-owned://managed-stage/${stageSessionId}`, this.workingDirectory);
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

function hasActiveManagedRoot(snapshot: IssueSnapshot): boolean {
  return Object.values(snapshot.runtime_context_json.stage_sessions ?? {}).some((session) => (
    session.status === "running_root_turn" ||
    session.status === "waiting_children" ||
    session.status === "assessing" ||
    session.status === "cancelling"
  ));
}

function managedRootEpoch(snapshot: IssueSnapshot): number {
  const epoch = snapshot.runtime_context_json.managed_root_epoch;
  return Number.isInteger(epoch) && epoch > 0 ? epoch : 1;
}

function readSupervisorState(snapshot: IssueSnapshot): ManagedSupervisorState {
  const value = snapshot.runtime_context_json.managed_supervisor;
  if (!isRecord(value)) {
    return {
      rootDecisionRetries: {},
      rootDecisionRejections: {},
      taskResultRetries: {},
      taskResultRejections: {},
    };
  }
  return {
    rootDecisionRetries: numericRecord(value.rootDecisionRetries),
    rootDecisionRejections: codeArrayRecord(value.rootDecisionRejections),
    taskResultRetries: numericRecord(value.taskResultRetries),
    taskResultRejections: codeArrayRecord(value.taskResultRejections),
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
  delete state.rootDecisionRejections[stageSessionId];
}

function resetTaskRetry(snapshot: IssueSnapshot, runId: string): void {
  const state = mutableSupervisorState(snapshot);
  delete state.taskResultRetries[runId];
  delete state.taskResultRejections[runId];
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

function validateAbortedChildren(
  snapshot: IssueSnapshot,
  session: ManagedStageSession,
  handles: ManagedHostChildHandle[],
): Array<{ run: ManagedAgentRun; task: ManagedTask }> {
  const activeRuns = runsForSession(snapshot, session.stage_session_id)
    .filter((run) => run.status === "queued" || run.status === "running" || run.status === "cancelling");
  const observedByRunId = new Map(handles.map((handle) => [handle.runId, handle]));
  if (observedByRunId.size !== handles.length) {
    throw new Error("Managed abort observation contains duplicate children");
  }
  const persistedRuns = new Map(runsForSession(snapshot, session.stage_session_id).map((run) => [run.run_id, run]));
  for (const handle of handles) {
    const persisted = persistedRuns.get(handle.runId);
    if (
      !persisted ||
      handle.sessionId !== persisted.session_id ||
      handle.taskId !== persisted.task_id ||
      handle.parentSessionId !== session.root_session_id
    ) {
      throw new Error(`Managed abort observation child ${handle.runId} is not part of the stage tree`);
    }
  }
  return activeRuns.map((run) => {
    const handle = observedByRunId.get(run.run_id);
    if (!handle) throw new Error(`Managed abort observation is missing run ${run.run_id}`);
    validateSessionHandle(handle);
    if (
      handle.sessionId !== run.session_id ||
      handle.taskId !== run.task_id ||
      handle.parentSessionId !== session.root_session_id ||
      handle.executionStatus === "queued" ||
      handle.executionStatus === "running" ||
      handle.executionStatus === "cancelling"
    ) {
      throw new Error(`Managed abort observation for run ${run.run_id} is not terminal`);
    }
    return { run, task: requiredTask(snapshot, run.task_id) };
  });
}

function managedCancellationCompleted(snapshot: IssueSnapshot, stageSessionId: string): boolean {
  const cancellations = snapshot.runtime_context_json.managed_stage_cancellations;
  if (!isRecord(cancellations)) return false;
  const cancellation = cancellations[stageSessionId];
  return isRecord(cancellation) && cancellation.status === "completed";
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

function rootRejectionFromMessages(codes: string[]): string[] {
  const text = codes.join(" ");
  const actionableCodes = [...text.matchAll(/\b(?:MANAGED|UNKNOWN|REQUIRED|ROOT_DECISION)_[A-Z0-9_]+\b/g)]
    .map((match) => match[0])
    .filter((code) => code !== "MANAGED_STAGE_INVALID_DECISION")
    .filter((code, index, all) => all.indexOf(code) === index);
  if (actionableCodes.length > 0) return actionableCodes;
  const reasons: string[] = [];
  if (/MANAGED_TASK_WRITE_SCOPE_CONFLICT/i.test(text)) reasons.push("MANAGED_TASK_WRITE_SCOPE_CONFLICT");
  if (/MANAGED_TASK_WRITE_SCOPE_MODE/i.test(text)) reasons.push("MANAGED_TASK_WRITE_SCOPE_MODE");
  if (reasons.length > 0) return reasons;
  return [codes.some((code) => code.includes("identity") || code.includes("revision"))
    ? "managed_root_decision_identity_invalid"
    : codes.some((code) => code.includes("invalid_decision"))
      ? "managed_root_decision_semantic_invalid"
      : "managed_root_decision_schema_invalid"];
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

function rootPromptForSnapshot(
  basePrompt: string,
  snapshot: IssueSnapshot,
  stage: string,
  role: RoleDefinition,
  workflow: WorkflowDefinition,
  stageWorkspacePath: string,
): string {
  const packet = isRecord(snapshot.runtime_context_json.issue_packet)
    ? snapshot.runtime_context_json.issue_packet
    : {};
  const acceptedEvidence = Object.values(snapshot.runtime_context_json.managed_tasks ?? {})
    .map((task) => task.accepted_result_artifact_id)
    .filter((value): value is string => value !== undefined)
    .sort()
    .slice(-32);
  const managedTaskResults = isRecord(snapshot.runtime_context_json.managed_task_results)
    ? snapshot.runtime_context_json.managed_task_results
    : {};
  const acceptedResults = Object.values(snapshot.runtime_context_json.managed_tasks ?? {})
    .filter((task) => task.status === "accepted")
    .map((task) => managedTaskResults[task.task_id])
    .filter(isRecord)
    .map((result) => ({
      artifact_id: boundedPromptField(result.artifact_id, 1_000),
      task_id: boundedPromptField(result.task_id, 500),
      profile: boundedPromptField(result.profile, 500),
      status: boundedPromptField(result.status, 128),
      summary: boundedPromptField(result.summary, 2_000),
      evidence_refs: Array.isArray(result.evidence_refs)
        ? result.evidence_refs.filter((value): value is string => typeof value === "string").slice(0, 32)
        : [],
    }))
    .slice(-32);
  const observedResults = Object.values(managedTaskResults)
    .filter(isRecord)
    .map((result) => ({
      artifact_id: boundedPromptField(result.artifact_id, 1_000),
      task_id: boundedPromptField(result.task_id, 500),
      profile: boundedPromptField(result.profile, 500),
      status: boundedPromptField(result.status, 128),
      summary: boundedPromptField(result.summary, 2_000),
      evidence_refs: Array.isArray(result.evidence_refs)
        ? result.evidence_refs.filter((value): value is string => typeof value === "string").slice(0, 32)
        : [],
    }))
    .slice(-32);
  const context = {
    issue_id: snapshot.issue_id,
    issue_number: issueNumberOf(snapshot),
    stage,
    role: role.agent,
    stage_execution_directory: stageWorkspacePath,
    title: boundedPromptField(packet.title, 1_000),
    acceptance_criteria: boundedPromptField(packet.raw_text ?? packet.body, 8_000),
    source_url: boundedPromptField(packet.source_url ?? packet.sourceUrl, 1_000),
    prior_evidence_refs: acceptedEvidence,
    accepted_task_results: acceptedResults,
    observed_task_results: observedResults,
    ...(Object.keys(managedCorrectionFeedback(snapshot)).length > 0
      ? { managed_correction_feedback: managedCorrectionFeedback(snapshot) }
      : {}),
  };
  return boundedPrompt([
    basePrompt,
    "Profile capability constraints:",
    rootProfileCapabilityGuidance(workflow, role),
    "Locked stage context:",
    JSON.stringify(context),
  ].join("\n\n"));
}

function rootCorrectionPromptFor(
  basePrompt: string,
  snapshot: IssueSnapshot,
  session: ManagedStageSession,
  state: ManagedSupervisorState,
  workflow: WorkflowDefinition,
  role: RoleDefinition,
  stageWorkspacePath: string,
): string {
  const context = {
    rejection_reason_codes: state.rootDecisionRejections[session.stage_session_id] ?? ["managed_root_decision_rejected"],
    retry_count: state.rootDecisionRetries[session.stage_session_id] ?? 0,
    expected: {
      schema: "root_decision schema",
      schema_version: "1.0",
      artifact_kind: "root_decision",
      issue_number: issueNumberOf(snapshot),
      stage: session.stage,
      stage_session_id: session.stage_session_id,
      decision_round: session.decision_round + 1,
      stage_execution_directory: stageWorkspacePath,
    },
    managed_correction_feedback: managedCorrectionFeedback(snapshot),
  };
  return boundedPrompt([
    basePrompt,
    "Profile capability constraints:",
    rootProfileCapabilityGuidance(workflow, role),
    "Persisted rejection context:",
    JSON.stringify(context),
    "Correction constraints:",
    rootCorrectionGuidance(context.rejection_reason_codes),
    "Verification feedback packet:",
    JSON.stringify(managedCorrectionFeedback(snapshot)),
  ].join("\n\n"));
}

function rootProfileCapabilityGuidance(workflow: WorkflowDefinition, role: RoleDefinition): string {
  const profiles = workflow.agent_profiles ?? {};
  const authorizedProfiles = [...(role.delegation?.allowed_profiles ?? [])]
    .sort()
    .map((name) => {
      const profile = profiles[name];
      return profile ? { name, tools: [...profile.tools].sort(), workspace_mode: profile.workspace_mode } : { name, tools: [], workspace_mode: "read_only" };
    });
  const releaseOwner = Object.entries(workflow.roles)
    .find(([, candidate]) => candidate.artifact === "release_result")?.[0];
  const releaseMutationsAllowed = role.artifact === "release_result";
  return [
    `Authorized profile capabilities: ${JSON.stringify(authorizedProfiles)}`,
    "A task objective does not grant capabilities beyond its selected profile. Command-line, git, and live remote checks require a profile whose locked tools include bash; file edits require edit plus a non-read-only workspace mode.",
    "Every read_only task must declare an empty write_scope. A profile without the necessary tool must not be selected merely because its name sounds suitable.",
    `Stage release mutation permission: ${JSON.stringify({ release_mutations_allowed: releaseMutationsAllowed, release_operations_owner: releaseOwner })}`,
    "When release_mutations_allowed is false, managed tasks may prepare and create or reuse a pull request when their profile permits it, but must not merge it, close the issue, sync the base branch, delete branches, or perform release cleanup.",
    "Issue-level acceptance criteria may include later release outcomes. Assess only the current stage artifact and defer those mutations to the declared release owner.",
    "The locked delegation maxDepth=1 means no task may depend on a task that itself has dependencies. Do not model verify-then-release as a two-level dependency chain; complete the current dependency-ready tasks first, then let a later root turn add the next task batch.",
    "For a pass assessment, task_results_reviewed must contain exact persisted task_id values, never artifact IDs. Put accepted task-result artifact IDs and other concrete proof IDs in the requirement and stage_artifact evidence_refs arrays.",
    "Use only exact evidence_refs persisted by accepted child results or the accepted task-result artifact IDs; do not invent assessment IDs, stage-session IDs, or command labels that are not present in persisted child evidence.",
    "Assess only the current stage's task graph. A verification or release root must first delegate and complete its own stage-local tasks; prior-stage task IDs cannot appear in this stage's task_results_reviewed and prior-stage proof belongs in prior_evidence_refs.",
  ].join("\n");
}

function acceptedEvidenceForSession(snapshot: IssueSnapshot, stageSessionId: string): Set<string> {
  const evidence = new Set<string>();
  const taskResults = isRecord(snapshot.runtime_context_json.managed_task_results)
    ? snapshot.runtime_context_json.managed_task_results
    : {};
  for (const task of tasksForSession(snapshot, stageSessionId)) {
    if (task.status !== "accepted") continue;
    if (task.accepted_result_artifact_id !== undefined) evidence.add(task.accepted_result_artifact_id);
    const result = taskResults[task.task_id];
    if (!isRecord(result) || !Array.isArray(result.evidence_refs)) continue;
    for (const evidenceRef of result.evidence_refs) {
      if (typeof evidenceRef === "string" && evidenceRef.length > 0) evidence.add(evidenceRef);
    }
  }
  return evidence;
}

function rootCorrectionGuidance(reasonCodes: string[]): string {
  const guidance: string[] = [];
  if (reasonCodes.includes("MANAGED_TASK_WRITE_SCOPE_MODE")) {
    guidance.push("Tasks using a read_only profile such as scout or tester must have an empty write_scope; assign every writing task to a profile authorized to edit.");
  }
  if (reasonCodes.includes("MANAGED_TASK_WRITE_SCOPE_CONFLICT")) {
    guidance.push("Delegated writers share the host workspace unless an isolated workspace is explicitly available; split overlapping write_scope paths before retrying parallel work.");
  }
  if (reasonCodes.includes("MANAGED_TASK_MAX_DEPTH")) {
    guidance.push("Keep the dependency DAG within the role's maxDepth=1: a task may depend on a root-level prerequisite, but do not create a dependency chain with depth 2 or greater.");
  }
  return guidance.length > 0
    ? guidance.join("\n")
    : "Rebuild the decision from the persisted rejection codes and keep every task within the locked delegation policy.";
}

function childCorrectionPromptFor(
  basePrompt: string,
  snapshot: IssueSnapshot,
  run: ManagedAgentRun,
  task: ManagedTask,
  state: ManagedSupervisorState,
): string {
  const context = {
    rejection_reason_codes: state.taskResultRejections[run.run_id] ?? ["managed_task_result_rejected"],
    retry_count: state.taskResultRetries[run.run_id] ?? 0,
    expected: {
      schema: "task_result schema",
      schema_version: "1.0",
      artifact_kind: "task_result",
      issue_number: issueNumberOf(snapshot),
      stage: task.stage,
      stage_session_id: task.stage_session_id,
      task_id: task.task_id,
      run_id: run.run_id,
      profile: task.profile,
    },
    managed_correction_feedback: managedCorrectionFeedback(snapshot),
    pending_correction: isRecord(snapshot.runtime_context_json.managed_pending_corrections?.[run.run_id])
      ? snapshot.runtime_context_json.managed_pending_corrections?.[run.run_id]
      : undefined,
  };
  return boundedPrompt([basePrompt, "Persisted rejection context:", JSON.stringify(context), "Verification feedback packet:", JSON.stringify(managedCorrectionFeedback(snapshot))].join("\n\n"));
}

function boundedPromptField(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, maxLength);
}

function managedCorrectionFeedback(snapshot: IssueSnapshot): Record<string, unknown> {
  const value = snapshot.runtime_context_json.managed_correction_feedback;
  if (!isRecord(value)) return {};
  return {
    failure_owner: boundedPromptField(value.failure_owner, 128),
    feedback: Array.isArray(value.feedback)
      ? value.feedback.filter((item): item is string => typeof item === "string").map((item) => item.slice(0, 2_000)).slice(0, 32)
      : [],
    evidence_refs: Array.isArray(value.evidence_refs)
      ? value.evidence_refs.filter((item): item is string => typeof item === "string").map((item) => item.slice(0, 1_000)).slice(0, 32)
      : [],
    verification_stage_session_id: boundedPromptField(value.verification_stage_session_id, 500),
    verification_round: Number.isInteger(value.verification_round) ? value.verification_round : undefined,
  };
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

function codeArrayRecord(value: unknown): Record<string, string[]> {
  if (!isRecord(value)) return {};
  return Object.fromEntries(Object.entries(value).flatMap(([key, nested]) => {
    if (!Array.isArray(nested)) return [];
    const codes = nested.filter((entry): entry is string => isBoundedCode(entry)).slice(0, 16);
    return codes.length > 0 ? [[key, codes]] : [];
  }));
}

function normalizedReasonCodes(value: string | string[], fallback: string): string[] {
  const values = Array.isArray(value) ? value : [value];
  const codes = [...new Set(values.filter(isBoundedCode))].slice(0, 16);
  return codes.length > 0 ? codes : [boundedCode(fallback)];
}

function isBoundedCode(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 128 && /^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(value);
}

function boundedString(value: unknown, maxLength: number): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= maxLength;
}

function isCompactionRequired(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /context[_ -]?compaction|PI_MANAGED_CONTEXT_COMPACTION/i.test(message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
