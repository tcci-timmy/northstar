import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { validateArtifactPayload } from "../../src/runtime/artifacts.ts";
import { applyRuntimeEvents, newIssueSnapshot } from "../../src/runtime/state-machine.ts";
import { SqliteControlPlaneStore } from "../../src/runtime/store.ts";
import { validateWorkflow } from "../../src/types/workflow.ts";

const now = "2026-07-11T10:00:00.000Z";
const workflowDigest = "a".repeat(64);
const rootRoleDigest = "b".repeat(64);
const scoutProfileDigest = "c".repeat(64);
const managedRuntimeOptions = { managedChildTimeoutSeconds: 300 };

const workflow = validateWorkflow({
  id: "issue_to_pr_release",
  version: "3.0",
  required_host_capabilities: [
    "durable_session", "fork_child", "resume_session",
    "abort_run", "structured_decision", "parallel_children",
  ],
  roles: {
    implementation_root: {
      run_mode: "managed_root",
      agent: "engineering_root",
      load_skills: [],
      decision_artifact: "root_decision",
      timeout_seconds: 1800,
      delegation: {
        strategy: "root_planned",
        allowed_profiles: ["scout"],
        max_tasks: 4,
        max_parallel: 2,
        max_depth: 1,
        max_correction_rounds: 3,
        required_outcomes: ["root_assessment_passed"],
      },
      session_policy: { resume: "preferred", compact_before_replace: true },
    },
  },
  stages: { implementation: { lifecycle_state: "running", role: "implementation_root" } },
  agent_profiles: {
    scout: { model: "anthropic/claude-haiku", tools: ["read"], workspace_mode: "read_only" },
  },
});

test("managed stage events persist revision-pinned roots, tasks, and runs", () => {
  const result = applyRuntimeEvents(
    snapshot(),
    workflow,
    managedEvents(),
    managedRuntimeOptions,
  );

  const context = result.snapshot.runtime_context_json;
  assert.deepEqual(context.stage_sessions?.implementation, {
    stage_session_id: "stage:123:implementation:1",
    stage: "implementation",
    role_name: "implementation_root",
    root_session_id: "pi-root",
    root_session_file: "/sessions/root.jsonl",
    workflow_id: "issue_to_pr_release",
    workflow_version: "3.0",
    workflow_digest: workflowDigest,
    root_role_digest: rootRoleDigest,
    status: "waiting_children",
    generation: 1,
    decision_round: 1,
    correction_round: 0,
    task_ids: ["diagnose"],
  });
  assert.equal(context.managed_tasks?.diagnose.profile_digest, scoutProfileDigest);
  assert.equal(context.managed_tasks?.diagnose.status, "result_received");
  assert.equal(context.agent_runs?.["run:diagnose:1"].workflow_digest, workflowDigest);
  assert.equal(context.agent_runs?.["run:diagnose:1"].profile_digest, scoutProfileDigest);
  assert.equal(context.agent_runs?.["run:diagnose:1"].status, "succeeded");
  assert.equal(result.snapshot.current_session_id, "pi-root");
  assert.deepEqual(result.history.map((entry) => entry.event_type), [
    "managed_stage_root_created",
    "managed_root_decision",
    "managed_task_ready",
    "managed_child_spawned",
    "managed_child_observed",
    "managed_child_result",
  ]);
  assert.equal(result.effects.length, 0);
});

test("managed stage events reject cross-session and revision digest mismatches", () => {
  const started = applyRuntimeEvents(snapshot(), workflow, [managedEvents()[0]]);
  const result = applyRuntimeEvents(started.snapshot, workflow, [{
    type: "managed_root_decision",
    stage_session_id: "stage:999:implementation:1",
    root_session_id: "pi-root",
    root_generation: 1,
    workflow_digest: workflowDigest,
    root_role_digest: rootRoleDigest,
    profile_digests: { scout: scoutProfileDigest },
    decision: rootDecision(),
    at: now,
  }], managedRuntimeOptions);

  assert.equal(result.snapshot.runtime_context_json.managed_tasks, undefined);
  assert.deepEqual(result.operatorMessages.map((message) => message.code), ["managed_stage_identity_mismatch"]);
  assert.equal(result.history.length, 0);
});

test("managed roots can only be created for the active stage", () => {
  const inactive = snapshot();
  inactive.runtime_context_json.stage_cursor = "verification";
  const result = applyRuntimeEvents(inactive, workflow, [managedEvents()[0]]);

  assert.equal(result.snapshot.runtime_context_json.stage_sessions, undefined);
  assert.deepEqual(result.operatorMessages.map((message) => message.code), ["managed_stage_identity_mismatch"]);
  assert.equal(result.history.length, 0);
});

test("managed root creation is idempotent only for the exact root identity", () => {
  const created = applyRuntimeEvents(snapshot(), workflow, [managedEvents()[0]]);
  const replay = applyRuntimeEvents(created.snapshot, workflow, [managedEvents()[0]]);
  const changed = applyRuntimeEvents(created.snapshot, workflow, [{
    ...managedEvents()[0],
    root_session_id: "pi-other-root",
  }]);

  assert.deepEqual(replay.snapshot, created.snapshot);
  assert.equal(replay.history.length, 0);
  assert.equal(changed.snapshot.runtime_context_json.stage_sessions?.implementation.root_session_id, "pi-root");
  assert.deepEqual(changed.operatorMessages.map((message) => message.code), ["managed_stage_identity_mismatch"]);
  assert.equal(changed.history.length, 0);
});

test("stale roots cannot submit decisions or stage barriers after replacement", () => {
  const created = applyRuntimeEvents(snapshot(), workflow, [managedEvents()[0]]);
  const replaced = applyRuntimeEvents(created.snapshot, workflow, [{
    type: "managed_stage_root_replaced",
    stage_session_id: "stage:123:implementation:1",
    root_session_id: "pi-root",
    root_generation: 1,
    replacement_root_session_id: "pi-root-2",
    replacement_session_file: "/sessions/root-2.jsonl",
    replacement_root_generation: 2,
    reason: "context replacement",
    at: now,
  }]);
  const stale = applyRuntimeEvents(replaced.snapshot, workflow, [
    managedEvents()[1],
    {
      type: "managed_stage_barrier",
      stage_session_id: "stage:123:implementation:1",
      root_session_id: "pi-root",
      root_generation: 1,
      blockers: ["stale"],
      at: now,
    },
  ]);

  assert.equal(replaced.snapshot.runtime_context_json.stage_sessions?.implementation.root_session_id, "pi-root-2");
  assert.equal(replaced.snapshot.runtime_context_json.stage_sessions?.implementation.generation, 2);
  assert.equal(stale.snapshot.runtime_context_json.managed_tasks, undefined);
  assert.equal(stale.snapshot.runtime_context_json.stage_sessions?.implementation.barrier_blockers, undefined);
  assert.deepEqual(stale.operatorMessages.map((message) => message.code), [
    "managed_stage_identity_mismatch",
    "managed_stage_identity_mismatch",
  ]);
});

test("managed decisions reject unrecognized profile digest keys", () => {
  const created = applyRuntimeEvents(snapshot(), workflow, [managedEvents()[0]]);
  const result = applyRuntimeEvents(created.snapshot, workflow, [{
    ...managedEvents()[1],
    profile_digests: { scout: scoutProfileDigest, unknown: "d".repeat(64) },
  }], managedRuntimeOptions);

  assert.equal(result.snapshot.runtime_context_json.managed_tasks, undefined);
  assert.deepEqual(result.operatorMessages.map((message) => message.code), ["managed_stage_invalid_decision"]);
  assert.equal(result.history.length, 0);
});

test("managed decisions accept a task timeout equal to both root and runtime limits", () => {
  const equalLimitWorkflow = structuredClone(workflow);
  equalLimitWorkflow.roles.implementation_root.timeout_seconds = 300;
  const result = applyRuntimeEvents(snapshot(), equalLimitWorkflow, [{
    ...managedEvents()[0],
  }, {
    ...managedEvents()[1],
    decision: rootDecisionWithTimeout(300),
  }], managedRuntimeOptions);

  assert.equal(result.snapshot.runtime_context_json.managed_tasks?.diagnose.timeout_seconds, 300);
  assert.equal(result.operatorMessages.length, 0);
});

test("managed decisions reject task timeouts above the active root role limit", () => {
  const result = applyRuntimeEvents(snapshot(), workflow, [{
    ...managedEvents()[0],
  }, {
    ...managedEvents()[1],
    decision: rootDecisionWithTimeout(1801),
  }], { managedChildTimeoutSeconds: 2000 });

  assert.equal(result.snapshot.runtime_context_json.managed_tasks, undefined);
  assert.deepEqual(result.operatorMessages.map((message) => message.code), ["managed_stage_invalid_decision"]);
});

test("managed decisions reject task timeouts above the runtime child limit", () => {
  const result = applyRuntimeEvents(snapshot(), workflow, [{
    ...managedEvents()[0],
  }, {
    ...managedEvents()[1],
    decision: rootDecisionWithTimeout(301),
  }], managedRuntimeOptions);

  assert.equal(result.snapshot.runtime_context_json.managed_tasks, undefined);
  assert.deepEqual(result.operatorMessages.map((message) => message.code), ["managed_stage_invalid_decision"]);
});

test("managed decisions reject a missing runtime child timeout limit", () => {
  const result = applyRuntimeEvents(snapshot(), workflow, [managedEvents()[0], managedEvents()[1]]);

  assert.equal(result.snapshot.runtime_context_json.managed_tasks, undefined);
  assert.deepEqual(result.operatorMessages.map((message) => message.code), ["managed_stage_invalid_decision"]);
});

test("managed root and task artifacts validate their identities without raw profile material", () => {
  const decision = validateArtifactPayload({
    ...rootDecision(),
    workflow_digest: workflowDigest,
    root_role_digest: rootRoleDigest,
  }, workflow);
  const taskResult = validateArtifactPayload(taskResultArtifact(), workflow);

  assert.equal(decision.artifact_kind, "root_decision");
  assert.equal(taskResult.artifact_kind, "task_result");
  assert.throws(() => validateArtifactPayload({
    ...taskResultArtifact(),
    raw_transcript: "do not persist",
  }, workflow), /ARTIFACT_RAW_LOG_REJECTED/);
  assert.throws(() => validateArtifactPayload({
    ...rootDecision(),
    workflow_digest: "not-a-digest",
    root_role_digest: rootRoleDigest,
  }, workflow), /ARTIFACT_FIELD_TYPE/);
  assert.throws(() => validateArtifactPayload({
    ...taskResultArtifact(),
    command_metadata: { raw_yaml: "profile: do-not-persist" },
  }, workflow), /ARTIFACT_RAW_LOG_REJECTED/);
  assert.throws(() => validateArtifactPayload({
    ...taskResultArtifact(),
    command_metadata: { log: "do not persist" },
  }, workflow), /ARTIFACT_RAW_LOG_REJECTED/);
});

test("managed stage events reject cancellation for a task outside the stage session", () => {
  const started = applyRuntimeEvents(snapshot(), workflow, managedEvents(), managedRuntimeOptions);
  const result = applyRuntimeEvents(started.snapshot, workflow, [{
    type: "managed_stage_cancelled",
    stage_session_id: "stage:123:implementation:1",
    root_session_id: "pi-root",
    root_generation: 1,
    task_id: "other-task",
    at: now,
  }]);

  assert.equal(result.snapshot.runtime_context_json.stage_sessions?.implementation.status, "waiting_children");
  assert.deepEqual(result.operatorMessages.map((message) => message.code), ["managed_stage_identity_mismatch"]);
  assert.equal(result.history.length, 0);
});

test("managed stage events survive a real SQLite close and reopen atomically", () => {
  const directory = mkdtempSync(join(tmpdir(), "northstar-managed-events-"));
  const dbPath = join(directory, "control-plane.sqlite3");
  const store = SqliteControlPlaneStore.open(dbPath);
  try {
    store.createIssue(snapshot());
    const issue = store.getIssue("github:123");
    const result = applyRuntimeEvents(issue, workflow, managedEvents(), managedRuntimeOptions);
    store.appendHistoryBatchAndUpdateSnapshot(issue.issue_id, result.history, result.snapshot);
  } finally {
    store.close();
  }

  const reopened = SqliteControlPlaneStore.open(dbPath);
  try {
    const persisted = reopened.getIssue("github:123");
    assert.equal(persisted.runtime_context_json.stage_sessions?.implementation.workflow_digest, workflowDigest);
    assert.equal(persisted.runtime_context_json.stage_sessions?.implementation.root_role_digest, rootRoleDigest);
    assert.equal(persisted.runtime_context_json.managed_tasks?.diagnose.profile_digest, scoutProfileDigest);
    assert.equal(persisted.runtime_context_json.agent_runs?.["run:diagnose:1"].session_id, "pi-child");
    assert.equal(reopened.listHistory("github:123").length, 6);
  } finally {
    reopened.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

function snapshot() {
  return newIssueSnapshot("github:123", {
    lifecycle_state: "running",
    stage_cursor: "implementation",
    runtime_context_json: {
      issue_packet: {
        issue_number: 123,
        title: "Persist managed events",
        acceptance_criteria: ["AC-1"],
      },
    },
  });
}

function managedEvents() {
  return [
    {
      type: "managed_stage_root_created" as const,
      stage: "implementation",
      stage_session_id: "stage:123:implementation:1",
      root_session_id: "pi-root",
      root_generation: 1,
      session_file: "/sessions/root.jsonl",
      workflow_id: "issue_to_pr_release",
      workflow_version: "3.0",
      workflow_digest: workflowDigest,
      root_role_digest: rootRoleDigest,
      at: now,
    },
    {
      type: "managed_root_decision" as const,
      stage_session_id: "stage:123:implementation:1",
      root_session_id: "pi-root",
      root_generation: 1,
      workflow_digest: workflowDigest,
      root_role_digest: rootRoleDigest,
      profile_digests: { scout: scoutProfileDigest },
      decision: rootDecision(),
      at: now,
    },
    { type: "managed_task_ready" as const, task_id: "diagnose", at: now },
    {
      type: "managed_child_spawned" as const,
      task_id: "diagnose",
      run_id: "run:diagnose:1",
      parent_run_id: "pi-root",
      session_id: "pi-child",
      session_file: "/sessions/child.jsonl",
      workflow_digest: workflowDigest,
      profile_digest: scoutProfileDigest,
      at: now,
    },
    {
      type: "managed_child_observed" as const,
      run_id: "run:diagnose:1",
      status: "running" as const,
      at: now,
    },
    {
      type: "managed_child_result" as const,
      run_id: "run:diagnose:1",
      task_id: "diagnose",
      artifact_id: "artifact:diagnose:1",
      result: taskResultArtifact(),
      at: now,
    },
  ];
}

function rootDecision() {
  return {
    schema_version: "1.0" as const,
    artifact_kind: "root_decision" as const,
    decision_id: "decision:implementation:1",
    issue_number: 123,
    stage: "implementation",
    stage_session_id: "stage:123:implementation:1",
    decision_round: 1,
    kind: "delegate" as const,
    observed_at: now,
    tasks: [{
      task_id: "diagnose",
      title: "Diagnose persistence path",
      objective: "Inspect the managed event persistence path",
      profile: "scout",
      required: true,
      depends_on: [],
      read_scope: ["src/runtime"],
      write_scope: [],
      timeout_seconds: 300,
      expected_result: "task_result" as const,
    }],
  };
}

function rootDecisionWithTimeout(timeoutSeconds: number) {
  const decision = rootDecision();
  decision.tasks[0].timeout_seconds = timeoutSeconds;
  return decision;
}

function taskResultArtifact() {
  return {
    schema_version: "1.0" as const,
    artifact_kind: "task_result" as const,
    issue_number: 123,
    stage: "implementation",
    stage_session_id: "stage:123:implementation:1",
    observed_at: now,
    task_id: "diagnose",
    run_id: "run:diagnose:1",
    profile: "scout",
    status: "succeeded" as const,
    summary: "Persistence path inspected",
    evidence_refs: ["evidence:diagnose:1"],
  };
}
