import type {
  DelegationPolicyDefinition,
  ManagedAgentRun,
  ManagedTask,
  RootDecision,
} from "../types/managed-agent.ts";

const defaultMaxDepth = 1;
const activeRunStatuses = new Set(["queued", "running", "cancelling"]);
const schedulableTaskStatuses = new Set(["planned", "ready"]);

export interface ManagedStageBarrierInput {
  tasks: Record<string, ManagedTask>;
  runs: Record<string, ManagedAgentRun>;
  rootDecision: RootDecision;
  evidenceIds: ReadonlySet<string>;
  delegationPolicy?: DelegationPolicyDefinition;
}

export type ManagedStageBarrierResult =
  | { status: "waiting"; blockers: string[] }
  | { status: "reject_root_decision"; reasons: string[] }
  | { status: "accept_stage_artifact"; transition: "advance" | "retry" | "return" | "block" | "fail" };

export function validateManagedTaskDag(
  tasks: Record<string, ManagedTask>,
  delegationPolicy?: DelegationPolicyDefinition,
): void {
  const taskIds = Object.keys(tasks).sort();
  const maxDepth = delegationPolicy?.max_depth ?? defaultMaxDepth;

  if (delegationPolicy && taskIds.length > delegationPolicy.max_tasks) {
    throw new Error(`MANAGED_TASK_LIMIT: ${taskIds.length} exceeds ${delegationPolicy.max_tasks}`);
  }

  for (const taskId of taskIds) {
    const task = tasks[taskId];
    if (task.task_id !== taskId) {
      throw new Error(`MANAGED_TASK_ID_MISMATCH: ${taskId} is keyed by ${task.task_id}`);
    }
    if (delegationPolicy && !delegationPolicy.allowed_profiles.includes(task.profile)) {
      throw new Error(`MANAGED_TASK_PROFILE_NOT_ALLOWED: ${taskId}:${task.profile}`);
    }
    for (const dependencyId of task.depends_on) {
      if (!tasks[dependencyId]) {
        throw new Error(`MANAGED_TASK_MISSING_DEPENDENCY: ${taskId}->${dependencyId}`);
      }
    }
  }

  const depths = new Map<string, number>();
  const visiting = new Set<string>();
  const stack: string[] = [];

  const depthOf = (taskId: string): number => {
    const knownDepth = depths.get(taskId);
    if (knownDepth !== undefined) return knownDepth;
    if (visiting.has(taskId)) {
      const cycleStart = stack.indexOf(taskId);
      const cycle = [...stack.slice(cycleStart), taskId].join(" -> ");
      throw new Error(`MANAGED_TASK_DEPENDENCY_CYCLE: ${cycle}`);
    }

    visiting.add(taskId);
    stack.push(taskId);
    const task = tasks[taskId];
    const depth = task.depends_on.length === 0
      ? 0
      : Math.max(...task.depends_on.map((dependencyId) => depthOf(dependencyId) + 1));
    stack.pop();
    visiting.delete(taskId);
    depths.set(taskId, depth);

    if (depth > maxDepth) {
      throw new Error(`MANAGED_TASK_MAX_DEPTH: ${taskId} has depth ${depth}, maximum is ${maxDepth}`);
    }
    return depth;
  };

  for (const taskId of taskIds) depthOf(taskId);
}

export function readyManagedTaskIds(tasks: Record<string, ManagedTask>): string[] {
  validateManagedTaskDag(tasks);
  return Object.keys(tasks)
    .filter((taskId) => {
      const task = tasks[taskId];
      return schedulableTaskStatuses.has(task.status)
        && task.depends_on.every((dependencyId) => tasks[dependencyId].status === "accepted");
    })
    .sort();
}

export function validateParallelWriteScopes(tasks: ManagedTask[]): void {
  const writers = tasks
    .filter((task) => task.write_scope.length > 0)
    .sort((left, right) => left.task_id.localeCompare(right.task_id));
  const violations: string[] = [];

  for (let leftIndex = 0; leftIndex < writers.length; leftIndex += 1) {
    const left = writers[leftIndex];
    if (left.workspace_mode === "read_only") violations.push(`MANAGED_TASK_WRITE_SCOPE_MODE: ${left.task_id} is read_only`);
    for (let rightIndex = leftIndex + 1; rightIndex < writers.length; rightIndex += 1) {
      const right = writers[rightIndex];
      const leftWorkspace = workspaceKey(left);
      const rightWorkspace = workspaceKey(right);
      if (leftWorkspace === undefined || rightWorkspace === undefined || leftWorkspace !== rightWorkspace) continue;
      for (const leftPath of left.write_scope) {
        for (const rightPath of right.write_scope) {
          if (pathsOverlap(leftPath, rightPath)) {
            violations.push(
              `MANAGED_TASK_WRITE_SCOPE_CONFLICT: ${left.task_id}:${leftPath} overlaps ${right.task_id}:${rightPath}`,
            );
          }
        }
      }
    }
  }
  if (violations.length > 0) throw new Error(violations.join("; "));
}

export function evaluateManagedStageBarrier(input: ManagedStageBarrierInput): ManagedStageBarrierResult {
  try {
    validateManagedTaskDag(input.tasks, input.delegationPolicy);
    validateParallelWriteScopes(Object.values(input.tasks));
  } catch (error) {
    return { status: "reject_root_decision", reasons: [errorMessage(error)] };
  }

  const unknownRunTasks = Object.values(input.runs)
    .filter((run) => !input.tasks[run.task_id])
    .sort((left, right) => left.run_id.localeCompare(right.run_id));
  if (unknownRunTasks.length > 0) {
    return {
      status: "reject_root_decision",
      reasons: unknownRunTasks.map((run) => `UNKNOWN_RUN_TASK:${run.run_id}:${run.task_id}`),
    };
  }

  const requiredTaskIds = Object.keys(input.tasks)
    .filter((taskId) => input.tasks[taskId].required)
    .sort();
  const activeRequiredRuns = Object.values(input.runs)
    .filter((run) => activeRunStatuses.has(run.status) && input.tasks[run.task_id].required)
    .sort((left, right) => left.run_id.localeCompare(right.run_id));
  if (activeRequiredRuns.length > 0) {
    return {
      status: "waiting",
      blockers: activeRequiredRuns.map((run) => `active_run:${run.run_id}`),
    };
  }

  const notAcceptedRequiredTasks = requiredTaskIds.filter((taskId) => input.tasks[taskId].status !== "accepted");
  if (notAcceptedRequiredTasks.length > 0) {
    return {
      status: "reject_root_decision",
      reasons: notAcceptedRequiredTasks.map((taskId) => `REQUIRED_TASK_NOT_ACCEPTED:${taskId}`),
    };
  }

  const unknownAcceptedResults = requiredTaskIds
    .map((taskId) => input.tasks[taskId])
    .filter((task) => task.accepted_result_artifact_id !== undefined)
    .filter((task) => !input.evidenceIds.has(task.accepted_result_artifact_id as string))
    .sort((left, right) => left.task_id.localeCompare(right.task_id));
  if (unknownAcceptedResults.length > 0) {
    return {
      status: "reject_root_decision",
      reasons: unknownAcceptedResults.map(
        (task) => `UNKNOWN_ACCEPTED_RESULT_REFERENCE:${task.task_id}:${task.accepted_result_artifact_id}`,
      ),
    };
  }

  if (input.rootDecision.kind === "blocked") {
    const reasons = unknownEvidence(input.rootDecision.evidence_refs, input.evidenceIds);
    return reasons.length > 0
      ? { status: "reject_root_decision", reasons }
      : { status: "accept_stage_artifact", transition: "block" };
  }

  if (input.rootDecision.kind !== "pass") {
    return { status: "reject_root_decision", reasons: ["ROOT_DECISION_NOT_PASS"] };
  }

  const reasons = passDecisionRejectionReasons(input);
  if (reasons.length > 0) return { status: "reject_root_decision", reasons };

  return {
    status: "accept_stage_artifact",
    transition: stageArtifactTransition(input.rootDecision),
  };
}

function passDecisionRejectionReasons(input: ManagedStageBarrierInput): string[] {
  const decision = input.rootDecision;
  if (decision.assessment.unresolved_defects.length > 0) {
    return ["UNRESOLVED_DEFECTS"];
  }

  const reasons: string[] = [];
  if (decision.assessment.requirements.length === 0) {
    reasons.push("ASSESSMENT_REQUIREMENTS_EMPTY");
  }
  const reviewedTaskIds = new Set(decision.assessment.task_results_reviewed);
  for (const taskId of [...reviewedTaskIds].sort()) {
    const task = input.tasks[taskId];
    if (!task) reasons.push(`UNKNOWN_TASK_RESULT_REFERENCE:${taskId}`);
    else if (task.status !== "accepted") reasons.push(`TASK_RESULT_NOT_ACCEPTED:${taskId}`);
  }
  for (const taskId of Object.keys(input.tasks).filter((id) => input.tasks[id].required).sort()) {
    if (!reviewedTaskIds.has(taskId)) reasons.push(`REQUIRED_TASK_RESULT_NOT_REVIEWED:${taskId}`);
  }
  for (const requirement of decision.assessment.requirements) {
    if (requirement.status !== "pass") reasons.push(`REQUIREMENT_NOT_PASSED:${requirement.id}`);
    if (requirement.evidence_refs.length === 0) reasons.push(`REQUIREMENT_EVIDENCE_EMPTY:${requirement.id}`);
    reasons.push(...unknownEvidence(requirement.evidence_refs, input.evidenceIds));
  }
  if (decision.stage_artifact.evidence_refs.length === 0) {
    reasons.push("STAGE_ARTIFACT_EVIDENCE_EMPTY");
  }
  reasons.push(...unknownEvidence(decision.stage_artifact.evidence_refs, input.evidenceIds));
  if (decision.stage_artifact.artifact_kind !== expectedArtifactKind(decision.stage)) {
    reasons.push(`STAGE_ARTIFACT_KIND_MISMATCH:${decision.stage_artifact.artifact_kind}`);
  }
  if (stageArtifactTransition(decision) === "advance" && decision.assessment.recommendation !== "advance") {
    reasons.push("ADVANCE_RECOMMENDATION_REQUIRED");
  }
  return [...new Set(reasons)];
}

function stageArtifactTransition(decision: Extract<RootDecision, { kind: "pass" }>): "advance" | "retry" | "return" | "block" | "fail" {
  const { artifact_kind: artifactKind, status } = decision.stage_artifact;
  if (status === "blocked") return "block";
  if (status === "failed_terminal") return "fail";
  if (status === "failed_retryable") return artifactKind === "verification_result" ? "return" : "retry";
  if (status === "pass" || status === "success" || status === "completed" || status === "ready_for_verification") {
    return "advance";
  }
  return "fail";
}

function expectedArtifactKind(stage: string): string {
  if (stage === "implementation") return "implementation_result";
  if (stage === "verification") return "verification_result";
  if (stage === "release") return "release_result";
  return "";
}

function unknownEvidence(evidenceRefs: string[], evidenceIds: ReadonlySet<string>): string[] {
  return [...new Set(evidenceRefs)]
    .filter((evidenceId) => !evidenceIds.has(evidenceId))
    .sort()
    .map((evidenceId) => `UNKNOWN_EVIDENCE:${evidenceId}`);
}

function workspaceKey(task: ManagedTask): string | undefined {
  if (task.workspace_path !== undefined) return task.workspace_path;
  return "<shared-workspace>";
}

function pathsOverlap(left: string, right: string): boolean {
  const normalizedLeft = normalizeScopePath(left);
  const normalizedRight = normalizeScopePath(right);
  return normalizedLeft === normalizedRight
    || normalizedLeft.startsWith(`${normalizedRight}/`)
    || normalizedRight.startsWith(`${normalizedLeft}/`);
}

function normalizeScopePath(scope: string): string {
  return scope.replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/$/, "");
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
