import assert from "node:assert/strict";
import test from "node:test";
import {
  evaluateManagedStageBarrier,
  readyManagedTaskIds,
  validateManagedTaskDag,
  validateParallelWriteScopes,
} from "../../src/runtime/managed-stage-policy.ts";
import type {
  ManagedAgentRun,
  ManagedAgentRunStatus,
  ManagedTask,
  ManagedTaskStatus,
  RootDecision,
} from "../../src/types/managed-agent.ts";

test("ready tasks require accepted dependencies and use lexical ordering", () => {
  const tasks = {
    zeta: task("zeta", [], "planned"),
    diagnose: task("diagnose", [], "accepted"),
    implement: task("implement", ["diagnose"], "planned"),
    analyze: task("analyze", ["diagnose"], "ready"),
    blocked: task("blocked", ["zeta"], "planned"),
  };

  assert.deepEqual(readyManagedTaskIds(tasks), ["analyze", "implement", "zeta"]);
});

test("task DAG rejects a missing dependency", () => {
  assert.throws(() => validateManagedTaskDag({
    implement: task("implement", ["diagnose"], "planned"),
  }), /MANAGED_TASK_MISSING_DEPENDENCY/);
});

test("task DAG rejects a cycle", () => {
  assert.throws(() => validateManagedTaskDag({
    a: task("a", ["b"], "planned"),
    b: task("b", ["a"], "planned"),
  }), /MANAGED_TASK_DEPENDENCY_CYCLE/);
});

test("task DAG rejects excessive dependency depth", () => {
  assert.throws(() => validateManagedTaskDag({
    root: task("root", [], "planned"),
    child: task("child", ["root"], "planned"),
    grandchild: task("grandchild", ["child"], "planned"),
  }), /MANAGED_TASK_MAX_DEPTH/);
});

test("parallel writes reject overlapping paths in one workspace", () => {
  assert.throws(() => validateParallelWriteScopes([
    task("a", [], "ready", ["src/todo.ts"], "/repo/worktree"),
    task("b", [], "ready", ["src/todo.ts"], "/repo/worktree"),
  ]), /MANAGED_TASK_WRITE_SCOPE_CONFLICT/);
});

test("parallel writes allow the same path in isolated workspaces", () => {
  assert.doesNotThrow(() => validateParallelWriteScopes([
    task("a", [], "ready", ["src/todo.ts"], "/repo/a"),
    task("b", [], "ready", ["src/todo.ts"], "/repo/b"),
  ]));
});

test("parallel writes treat missing isolated workspace paths as distinct", () => {
  assert.doesNotThrow(() => validateParallelWriteScopes([
    task("a", [], "ready", ["src/todo.ts"]),
    task("b", [], "ready", ["src/todo.ts"]),
  ]));
});

test("parallel writes keep missing non-isolated workspace paths shared", () => {
  const a = task("a", [], "ready", ["src/todo.ts"]);
  const b = task("b", [], "ready", ["src/todo.ts"]);
  a.workspace_mode = "release_root";
  b.workspace_mode = "release_root";

  assert.throws(() => validateParallelWriteScopes([a, b]), /MANAGED_TASK_WRITE_SCOPE_CONFLICT/);
});

test("stage barrier waits for one running required child", () => {
  const result = evaluateManagedStageBarrier({
    tasks: { implement: task("implement", [], "accepted", [], undefined, "evidence:1") },
    runs: { run1: run("run1", "implement", "running") },
    rootDecision: passDecision(),
    evidenceIds: new Set(["evidence:1"]),
  });
  assert.deepEqual(result, { status: "waiting", blockers: ["active_run:run1"] });
});

test("stage barrier rejects a pass with unresolved evidence", () => {
  const result = evaluateManagedStageBarrier({
    tasks: { implement: task("implement", [], "accepted", [], undefined, "evidence:1") },
    runs: {},
    rootDecision: passDecision(["evidence:missing"]),
    evidenceIds: new Set(["evidence:1"]),
  });

  assert.deepEqual(result, {
    status: "reject_root_decision",
    reasons: ["UNKNOWN_EVIDENCE:evidence:missing"],
  });
});

test("stage barrier rejects a pass with no assessment requirements", () => {
  const decision = passDecision();
  decision.assessment.requirements = [];

  const result = evaluateManagedStageBarrier({
    tasks: { implement: task("implement", [], "accepted", [], undefined, "evidence:1") },
    runs: {},
    rootDecision: decision,
    evidenceIds: new Set(["evidence:1"]),
  });

  assert.deepEqual(result, {
    status: "reject_root_decision",
    reasons: ["ASSESSMENT_REQUIREMENTS_EMPTY"],
  });
});

test("stage barrier rejects a requirement with no evidence", () => {
  const decision = passDecision();
  decision.assessment.requirements[0].evidence_refs = [];

  const result = evaluateManagedStageBarrier({
    tasks: { implement: task("implement", [], "accepted", [], undefined, "evidence:1") },
    runs: {},
    rootDecision: decision,
    evidenceIds: new Set(["evidence:1"]),
  });

  assert.deepEqual(result, {
    status: "reject_root_decision",
    reasons: ["REQUIREMENT_EVIDENCE_EMPTY:AC-1"],
  });
});

test("stage barrier rejects a stage artifact with no evidence", () => {
  const decision = passDecision();
  decision.stage_artifact.evidence_refs = [];

  const result = evaluateManagedStageBarrier({
    tasks: { implement: task("implement", [], "accepted", [], undefined, "evidence:1") },
    runs: {},
    rootDecision: decision,
    evidenceIds: new Set(["evidence:1"]),
  });

  assert.deepEqual(result, {
    status: "reject_root_decision",
    reasons: ["STAGE_ARTIFACT_EVIDENCE_EMPTY"],
  });
});

test("stage barrier rejects an unknown accepted result reference", () => {
  const result = evaluateManagedStageBarrier({
    tasks: { implement: task("implement", [], "accepted", [], undefined, "artifact:missing") },
    runs: {},
    rootDecision: passDecision(),
    evidenceIds: new Set(["evidence:1"]),
  });

  assert.deepEqual(result, {
    status: "reject_root_decision",
    reasons: ["UNKNOWN_ACCEPTED_RESULT_REFERENCE:implement:artifact:missing"],
  });
});

test("verification retryable failure returns after complete evaluation", () => {
  const decision = passDecision();
  decision.stage = "verification";
  decision.assessment.task_results_reviewed = ["review"];
  decision.stage_artifact = {
    artifact_kind: "verification_result",
    status: "failed_retryable",
    summary: "Implementation needs correction",
    evidence_refs: ["evidence:1"],
    failure_owner: "implementation",
  };

  const result = evaluateManagedStageBarrier({
    tasks: { review: task("review", [], "accepted", [], undefined, "evidence:1") },
    runs: {},
    rootDecision: decision,
    evidenceIds: new Set(["evidence:1"]),
  });

  assert.deepEqual(result, { status: "accept_stage_artifact", transition: "return" });
});

test("a successful stage artifact advances after all required tasks are accepted", () => {
  const result = evaluateManagedStageBarrier({
    tasks: { implement: task("implement", [], "accepted", [], undefined, "evidence:1") },
    runs: {},
    rootDecision: passDecision(),
    evidenceIds: new Set(["evidence:1"]),
  });

  assert.deepEqual(result, { status: "accept_stage_artifact", transition: "advance" });
});

test("a successful stage artifact cannot advance with a retry recommendation", () => {
  const decision = passDecision();
  decision.assessment.recommendation = "retry";

  const result = evaluateManagedStageBarrier({
    tasks: { implement: task("implement", [], "accepted", [], undefined, "evidence:1") },
    runs: {},
    rootDecision: decision,
    evidenceIds: new Set(["evidence:1"]),
  });

  assert.deepEqual(result, {
    status: "reject_root_decision",
    reasons: ["ADVANCE_RECOMMENDATION_REQUIRED"],
  });
});

function task(
  taskId: string,
  dependsOn: string[],
  status: ManagedTaskStatus,
  writeScope: string[] = [],
  workspacePath?: string,
  acceptedResultArtifactId?: string,
): ManagedTask {
  return {
    task_id: taskId,
    stage_session_id: "stage:github:123:implementation:1",
    stage: "implementation",
    title: taskId,
    objective: `Complete ${taskId}`,
    profile: writeScope.length === 0 ? "scout" : "implementer",
    required: true,
    depends_on: dependsOn,
    read_scope: ["src", "tests"],
    write_scope: writeScope,
    workspace_mode: writeScope.length === 0 ? "read_only" : "isolated_worktree",
    workspace_path: workspacePath,
    expected_result: "task_result",
    max_attempts: 2,
    max_correction_rounds: 3,
    timeout_seconds: 300,
    status,
    accepted_result_artifact_id: acceptedResultArtifactId,
  };
}

function run(runId: string, taskId: string, status: ManagedAgentRunStatus): ManagedAgentRun {
  return {
    run_id: runId,
    idempotency_key: `managed-run:${runId}`,
    stage_session_id: "stage:github:123:implementation:1",
    task_id: taskId,
    profile: "implementer",
    parent_run_id: "pi-root",
    session_id: `pi-${runId}`,
    session_file: `/sessions/${runId}.jsonl`,
    status,
    attempt: 1,
    correction_round: 0,
  };
}

function passDecision(evidenceRefs = ["evidence:1"]): RootDecision {
  return {
    schema_version: "1.0",
    artifact_kind: "root_decision",
    decision_id: "decision:impl:1",
    issue_number: 123,
    stage: "implementation",
    stage_session_id: "stage:github:123:implementation:1",
    decision_round: 1,
    kind: "pass",
    observed_at: "2026-07-11T10:00:00.000Z",
    assessment: {
      assessment_id: "assessment:impl:1",
      requirements: [{ id: "AC-1", status: "pass", evidence_refs: evidenceRefs }],
      task_results_reviewed: ["implement"],
      unresolved_defects: [],
      risk_summary: "Focused change with passing evidence",
      recommendation: "advance",
    },
    stage_artifact: {
      artifact_kind: "implementation_result",
      status: "ready_for_verification",
      summary: "Implementation complete",
      evidence_refs: evidenceRefs,
    },
  };
}
