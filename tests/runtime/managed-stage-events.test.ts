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
  const { creation_fingerprint, decision_fingerprint, ...session } = context.stage_sessions?.implementation ?? {};
  assert.deepEqual(session, {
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
    decision_id: "decision:implementation:1",
    decision_round: 1,
    correction_round: 0,
    task_ids: ["diagnose"],
  });
  assert.match(String(creation_fingerprint), /^[a-f0-9]{64}$/);
  assert.match(String(decision_fingerprint), /^[a-f0-9]{64}$/);
  assert.equal(context.managed_tasks?.diagnose.profile_digest, scoutProfileDigest);
  assert.equal(context.managed_tasks?.diagnose.workspace_path, "/workspace/runtime/stage-123-implementation-1");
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

test("delegated tasks require an absolute runtime-authored workspace binding", () => {
  const events = managedEvents();
  events[1] = { ...events[1], task_workspace_path: "relative/ambient-checkout" };
  const result = applyRuntimeEvents(snapshot(), workflow, events.slice(0, 2), managedRuntimeOptions);

  assert.equal(result.snapshot.runtime_context_json.managed_tasks, undefined);
  assert.deepEqual(result.operatorMessages.map((message) => message.code), ["managed_stage_invalid_decision"]);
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
    task_workspace_path: "/workspace/runtime/stage-999-implementation-1",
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
  const divergentReplay = applyRuntimeEvents(created.snapshot, workflow, [{
    ...managedEvents()[0],
    at: "2026-07-11T10:01:00.000Z",
  }]);
  const changed = applyRuntimeEvents(created.snapshot, workflow, [{
    ...managedEvents()[0],
    root_session_id: "pi-other-root",
  }]);

  assert.deepEqual(replay.snapshot, created.snapshot);
  assert.equal(replay.history.length, 0);
  assert.deepEqual(divergentReplay.snapshot, created.snapshot);
  assert.equal(divergentReplay.history.length, 0);
  assert.deepEqual(divergentReplay.operatorMessages.map((message) => message.code), ["managed_stage_identity_mismatch"]);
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
    reason: "context_replacement",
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

test("stale roots cannot cancel task or run state after replacement", () => {
  const started = applyRuntimeEvents(snapshot(), workflow, managedEvents(), managedRuntimeOptions);
  const replaced = applyRuntimeEvents(started.snapshot, workflow, [{
    type: "managed_stage_root_replaced",
    stage_session_id: "stage:123:implementation:1",
    root_session_id: "pi-root",
    root_generation: 1,
    replacement_root_session_id: "pi-root-2",
    replacement_session_file: "/sessions/root-2.jsonl",
    replacement_root_generation: 2,
    reason: "context_replacement",
    at: now,
  }]);
  const stale = applyRuntimeEvents(replaced.snapshot, workflow, [{
    type: "managed_stage_cancelled",
    stage_session_id: "stage:123:implementation:1",
    root_session_id: "pi-root",
    root_generation: 1,
    task_id: "diagnose",
    run_id: "run:diagnose:1",
    at: now,
  }]);

  assert.equal(stale.snapshot.runtime_context_json.managed_tasks?.diagnose.status, "result_received");
  assert.equal(stale.snapshot.runtime_context_json.agent_runs?.["run:diagnose:1"].status, "succeeded");
  assert.equal(stale.snapshot.runtime_context_json.stage_sessions?.implementation.status, "running_root_turn");
  assert.equal(stale.history.length, 0);
  assert.deepEqual(stale.operatorMessages.map((message) => message.code), ["managed_stage_identity_mismatch"]);
});

test("managed replacement reasons and barrier blockers persist only strict codes", () => {
  const created = applyRuntimeEvents(snapshot(), workflow, [managedEvents()[0]]);
  const unsafeReplacement = applyRuntimeEvents(created.snapshot, workflow, [{
    type: "managed_stage_root_replaced",
    stage_session_id: "stage:123:implementation:1",
    root_session_id: "pi-root",
    root_generation: 1,
    replacement_root_session_id: "pi-root-2",
    replacement_session_file: "/sessions/root-2.jsonl",
    replacement_root_generation: 2,
    reason: "raw_prompt:do-not-persist",
    at: now,
  }]);
  const unsafeBarrier = applyRuntimeEvents(created.snapshot, workflow, [{
    type: "managed_stage_barrier",
    stage_session_id: "stage:123:implementation:1",
    root_session_id: "pi-root",
    root_generation: 1,
    blockers: ["prompt:do-not-persist"],
    at: now,
  }]);
  const replaced = applyRuntimeEvents(created.snapshot, workflow, [{
    type: "managed_stage_root_replaced",
    stage_session_id: "stage:123:implementation:1",
    root_session_id: "pi-root",
    root_generation: 1,
    replacement_root_session_id: "pi-root-2",
    replacement_session_file: "/sessions/root-2.jsonl",
    replacement_root_generation: 2,
    reason: "context_replacement",
    at: now,
  }]);
  const barrier = applyRuntimeEvents(replaced.snapshot, workflow, [{
    type: "managed_stage_barrier",
    stage_session_id: "stage:123:implementation:1",
    root_session_id: "pi-root-2",
    root_generation: 2,
    blockers: ["active_run:diagnose"],
    at: now,
  }]);

  assert.equal(unsafeReplacement.snapshot.runtime_context_json.stage_sessions?.implementation.root_session_id, "pi-root");
  assert.equal(unsafeReplacement.history.length, 0);
  assert.equal(unsafeBarrier.snapshot.runtime_context_json.stage_sessions?.implementation.barrier_blockers, undefined);
  assert.equal(unsafeBarrier.history.length, 0);
  assert.deepEqual(unsafeReplacement.operatorMessages.map((message) => message.code), ["managed_stage_invalid_durable_fields"]);
  assert.deepEqual(unsafeBarrier.operatorMessages.map((message) => message.code), ["managed_stage_invalid_durable_fields"]);
  assert.equal(replaced.snapshot.runtime_context_json.stage_sessions?.implementation.replacement_reason, "context_replacement");
  assert.equal(replaced.history[0]?.payload.reason, "context_replacement");
  assert.deepEqual(barrier.snapshot.runtime_context_json.stage_sessions?.implementation.barrier_blockers, ["active_run:diagnose"]);
  assert.deepEqual(barrier.history[0]?.payload.blockers, ["active_run:diagnose"]);
});

test("root events require the current stage and root projections", () => {
  const started = applyRuntimeEvents(snapshot(), workflow, managedEvents(), managedRuntimeOptions);
  const oldStage = structuredClone(started.snapshot);
  oldStage.runtime_context_json.stage_cursor = "verification";
  const rejected = applyRuntimeEvents(oldStage, workflow, [
    managedEvents()[1],
    {
      type: "managed_stage_barrier",
      stage_session_id: "stage:123:implementation:1",
      root_session_id: "pi-root",
      root_generation: 1,
      blockers: ["active_run:diagnose"],
      at: now,
    },
    {
      type: "managed_stage_cancelled",
      stage_session_id: "stage:123:implementation:1",
      root_session_id: "pi-root",
      root_generation: 1,
      task_id: "diagnose",
      run_id: "run:diagnose:1",
      at: now,
    },
  ], managedRuntimeOptions);

  assert.equal(rejected.snapshot.runtime_context_json.managed_tasks?.diagnose.status, "result_received");
  assert.equal(rejected.snapshot.runtime_context_json.agent_runs?.["run:diagnose:1"].status, "succeeded");
  assert.equal(rejected.history.length, 0);
  assert.deepEqual(rejected.operatorMessages.map((message) => message.code), [
    "managed_stage_identity_mismatch",
    "managed_stage_identity_mismatch",
    "managed_stage_identity_mismatch",
  ]);
});

test("suspended roots reject work but allow current resume and replacement recovery", () => {
  const created = applyRuntimeEvents(snapshot(), workflow, [managedEvents()[0]]);
  const suspended = applyRuntimeEvents(created.snapshot, workflow, [{
    type: "managed_stage_root_suspended",
    stage_session_id: "stage:123:implementation:1",
    root_session_id: "pi-root",
    root_generation: 1,
    root_session_status: "resumable",
    at: now,
  }]);
  const blocked = applyRuntimeEvents(suspended.snapshot, workflow, [
    managedEvents()[1],
    {
      type: "managed_stage_barrier",
      stage_session_id: "stage:123:implementation:1",
      root_session_id: "pi-root",
      root_generation: 1,
      blockers: ["active_run:diagnose"],
      at: now,
    },
    {
      type: "managed_stage_cancelled",
      stage_session_id: "stage:123:implementation:1",
      root_session_id: "pi-root",
      root_generation: 1,
      at: now,
    },
  ], managedRuntimeOptions);
  const resumed = applyRuntimeEvents(suspended.snapshot, workflow, [{
    type: "managed_stage_root_resumed",
    stage_session_id: "stage:123:implementation:1",
    root_session_id: "pi-root",
    root_generation: 1,
    at: now,
  }]);
  const suspendedAgain = applyRuntimeEvents(resumed.snapshot, workflow, [{
    type: "managed_stage_root_suspended",
    stage_session_id: "stage:123:implementation:1",
    root_session_id: "pi-root",
    root_generation: 1,
    root_session_status: "resumable",
    at: now,
  }]);
  const replaced = applyRuntimeEvents(suspendedAgain.snapshot, workflow, [{
    type: "managed_stage_root_replaced",
    stage_session_id: "stage:123:implementation:1",
    root_session_id: "pi-root",
    root_generation: 1,
    replacement_root_session_id: "pi-root-2",
    replacement_session_file: "/sessions/root-2.jsonl",
    replacement_root_generation: 2,
    reason: "context_replacement",
    at: now,
  }]);

  assert.equal(blocked.snapshot.runtime_context_json.stage_sessions?.implementation.status, "suspended");
  assert.equal(blocked.history.length, 0);
  assert.deepEqual(blocked.operatorMessages.map((message) => message.code), [
    "managed_stage_identity_mismatch",
    "managed_stage_identity_mismatch",
    "managed_stage_identity_mismatch",
  ]);
  assert.equal(resumed.snapshot.runtime_context_json.stage_sessions?.implementation.status, "running_root_turn");
  assert.equal(replaced.snapshot.runtime_context_json.stage_sessions?.implementation.root_session_id, "pi-root-2");
  assert.equal(replaced.snapshot.runtime_context_json.stage_sessions?.implementation.generation, 2);
});

test("managed stage session ids use canonical delimited issue identity", () => {
  const canonicalGithub = applyRuntimeEvents(snapshot(), workflow, [{
    ...managedEvents()[0],
    stage_session_id: "stage:github:123:implementation:1",
  }]);
  const issueTwelve = snapshot();
  issueTwelve.issue_id = "github:12";
  issueTwelve.runtime_context_json.issue_packet = {
    ...issueTwelve.runtime_context_json.issue_packet,
    issue_number: 12,
  };
  const collision = applyRuntimeEvents(issueTwelve, workflow, [{
    ...managedEvents()[0],
    stage_session_id: "stage:github:123:implementation:1",
  }]);

  assert.equal(canonicalGithub.snapshot.runtime_context_json.stage_sessions?.implementation.stage_session_id, "stage:github:123:implementation:1");
  assert.equal(collision.snapshot.runtime_context_json.stage_sessions, undefined);
  assert.deepEqual(collision.operatorMessages.map((message) => message.code), ["managed_stage_identity_mismatch"]);
});

test("managed root decision exact replays preserve in-flight task state", () => {
  const events = managedEvents();
  const started = applyRuntimeEvents(snapshot(), workflow, events.slice(0, 5), managedRuntimeOptions);
  const replay = applyRuntimeEvents(started.snapshot, workflow, [events[1]], managedRuntimeOptions);

  assert.equal(replay.snapshot.runtime_context_json.stage_sessions?.implementation.decision_id, "decision:implementation:1");
  assert.equal(replay.snapshot.runtime_context_json.managed_tasks?.diagnose.status, "running");
  assert.equal(replay.snapshot.runtime_context_json.agent_runs?.["run:diagnose:1"].status, "running");
  assert.equal(replay.history.length, 0);
  assert.equal(replay.operatorMessages.length, 0);
});

test("managed root decision replays require the accepted decision fingerprint", () => {
  const events = managedEvents();
  const started = applyRuntimeEvents(snapshot(), workflow, events.slice(0, 2), managedRuntimeOptions);
  const changedBody = rootDecision();
  changedBody.tasks[0].objective = "A different bounded objective";
  const rejected = applyRuntimeEvents(started.snapshot, workflow, [{
    ...events[1],
    decision: changedBody,
  }], managedRuntimeOptions);

  assert.match(String(started.snapshot.runtime_context_json.stage_sessions?.implementation.decision_fingerprint), /^[a-f0-9]{64}$/);
  assert.deepEqual(rejected.snapshot.runtime_context_json.managed_tasks, started.snapshot.runtime_context_json.managed_tasks);
  assert.equal(rejected.history.length, 0);
  assert.deepEqual(rejected.operatorMessages.map((message) => message.code), ["managed_stage_invalid_decision"]);
});

test("delegate task contracts reject extra or raw-shaped fields before persistence", () => {
  for (const [field, value] of [
    ["Profile", "raw-profile"],
    ["Prompt", "do not persist"],
    ["Raw_YAML", "profile: do-not-persist"],
  ] as const) {
    const decision = rootDecision();
    Object.assign(decision.tasks[0], { [field]: value });
    assert.throws(() => validateArtifactPayload(decision, workflow), /ARTIFACT_(RAW_LOG_REJECTED|FIELD_TYPE)/);
  }

  const result = applyRuntimeEvents(snapshot(), workflow, [managedEvents()[0], {
    ...managedEvents()[1],
    decision: {
      ...rootDecision(),
      tasks: [{
        ...rootDecision().tasks[0],
        untrusted_metadata: { nested: "must not persist" },
      }],
    } as never,
  }], managedRuntimeOptions);

  assert.equal(result.snapshot.runtime_context_json.managed_tasks, undefined);
  assert.equal(result.history.length, 1);
  assert.deepEqual(result.operatorMessages.map((message) => message.code), ["managed_stage_invalid_decision"]);
});

test("managed assessments persist only bounded durable identifiers", () => {
  const created = applyRuntimeEvents(snapshot(), workflow, [managedEvents()[0]]);
  const unsafe = applyRuntimeEvents(created.snapshot, workflow, [{
    type: "managed_root_assessed",
    stage_session_id: "stage:123:implementation:1",
    root_session_id: "pi-root",
    root_generation: 1,
    assessment_id: "raw_prompt:do-not-persist",
    at: now,
  }]);
  const accepted = applyRuntimeEvents(created.snapshot, workflow, [{
    type: "managed_root_assessed",
    stage_session_id: "stage:123:implementation:1",
    root_session_id: "pi-root",
    root_generation: 1,
    assessment_id: "assessment:ready",
    at: now,
  }]);

  assert.equal(unsafe.snapshot.runtime_context_json.stage_sessions?.implementation.last_assessment_id, undefined);
  assert.equal(unsafe.history.length, 0);
  assert.deepEqual(unsafe.operatorMessages.map((message) => message.code), ["managed_stage_invalid_durable_fields"]);
  assert.equal(accepted.snapshot.runtime_context_json.stage_sessions?.implementation.last_assessment_id, "assessment:ready");
  assert.equal(accepted.history[0]?.payload.assessment_id, "assessment:ready");
});

test("managed child transitions are current-session fenced and replay-safe", () => {
  const events = managedEvents();
  const planned = applyRuntimeEvents(snapshot(), workflow, events.slice(0, 2), managedRuntimeOptions);
  const ready = applyRuntimeEvents(planned.snapshot, workflow, [events[2]], managedRuntimeOptions);
  const readyReplay = applyRuntimeEvents(ready.snapshot, workflow, [events[2]], managedRuntimeOptions);
  const spawned = applyRuntimeEvents(ready.snapshot, workflow, [events[3]], managedRuntimeOptions);
  const spawnReplay = applyRuntimeEvents(spawned.snapshot, workflow, [events[3]], managedRuntimeOptions);
  const spawnConflict = applyRuntimeEvents(spawned.snapshot, workflow, [{
    ...events[3],
    session_file: "/sessions/conflicting-child.jsonl",
  }], managedRuntimeOptions);
  const oldStage = structuredClone(spawned.snapshot);
  oldStage.runtime_context_json.stage_cursor = "verification";
  const delayed = applyRuntimeEvents(oldStage, workflow, [events[4], events[5]], managedRuntimeOptions);
  const terminalRoot = structuredClone(spawned.snapshot);
  terminalRoot.runtime_context_json.stage_sessions!.implementation.status = "completed";
  const terminal = applyRuntimeEvents(terminalRoot, workflow, [events[4]], managedRuntimeOptions);

  assert.equal(ready.snapshot.runtime_context_json.managed_tasks?.diagnose.status, "ready");
  assert.equal(readyReplay.history.length, 0);
  assert.equal(readyReplay.operatorMessages.length, 0);
  assert.equal(spawnReplay.history.length, 0);
  assert.equal(spawnReplay.operatorMessages.length, 0);
  assert.deepEqual(spawnConflict.operatorMessages.map((message) => message.code), ["managed_stage_identity_mismatch"]);
  assert.equal(spawnConflict.history.length, 0);
  assert.equal(delayed.snapshot.runtime_context_json.agent_runs?.["run:diagnose:1"].status, "queued");
  assert.equal(delayed.snapshot.runtime_context_json.managed_tasks?.diagnose.status, "queued");
  assert.equal(delayed.history.length, 0);
  assert.deepEqual(delayed.operatorMessages.map((message) => message.code), [
    "managed_stage_identity_mismatch",
    "managed_stage_identity_mismatch",
  ]);
  assert.equal(terminal.snapshot.runtime_context_json.agent_runs?.["run:diagnose:1"].status, "queued");
  assert.equal(terminal.history.length, 0);
  assert.deepEqual(terminal.operatorMessages.map((message) => message.code), ["managed_stage_identity_mismatch"]);
});

test("managed child execution survives suspension but rejects terminal revival and result conflicts", () => {
  const events = managedEvents();
  const spawned = applyRuntimeEvents(snapshot(), workflow, events.slice(0, 4), managedRuntimeOptions);
  const suspended = applyRuntimeEvents(spawned.snapshot, workflow, [{
    type: "managed_stage_root_suspended",
    stage_session_id: "stage:123:implementation:1",
    root_session_id: "pi-root",
    root_generation: 1,
    root_session_status: "resumable",
    at: now,
  }]);
  const completed = applyRuntimeEvents(suspended.snapshot, workflow, [events[4], events[5]], managedRuntimeOptions);
  const replay = applyRuntimeEvents(completed.snapshot, workflow, [events[5]], managedRuntimeOptions);
  const rejected = applyRuntimeEvents(completed.snapshot, workflow, [events[4], {
    ...events[5],
    artifact_id: "artifact:diagnose:conflict",
  }], managedRuntimeOptions);
  const readyAfterTerminal = applyRuntimeEvents(completed.snapshot, workflow, [events[2]], managedRuntimeOptions);

  assert.equal(completed.snapshot.runtime_context_json.stage_sessions?.implementation.status, "suspended");
  assert.equal(completed.snapshot.runtime_context_json.agent_runs?.["run:diagnose:1"].status, "succeeded");
  assert.equal(replay.history.length, 0);
  assert.equal(replay.operatorMessages.length, 0);
  assert.equal(rejected.history.length, 0);
  assert.deepEqual(rejected.operatorMessages.map((message) => message.code), [
    "managed_stage_invalid_child_state",
    "managed_stage_invalid_child_state",
  ]);
  assert.equal(readyAfterTerminal.history.length, 0);
  assert.deepEqual(readyAfterTerminal.operatorMessages.map((message) => message.code), ["managed_stage_invalid_child_state"]);
});

test("managed root decisions reject conflicting and non-monotonic identities", () => {
  const events = managedEvents();
  const started = applyRuntimeEvents(snapshot(), workflow, events.slice(0, 5), managedRuntimeOptions);
  const rejected = applyRuntimeEvents(started.snapshot, workflow, [{
    ...events[1],
    decision: rootDecisionWithIdentity("decision:conflict", 1),
  }, {
    ...events[1],
    decision: rootDecisionWithIdentity("decision:old", 0),
  }], managedRuntimeOptions);

  assert.equal(rejected.snapshot.runtime_context_json.managed_tasks?.diagnose.status, "running");
  assert.equal(rejected.snapshot.runtime_context_json.stage_sessions?.implementation.decision_id, "decision:implementation:1");
  assert.equal(rejected.history.length, 0);
  assert.deepEqual(rejected.operatorMessages.map((message) => message.code), [
    "managed_stage_invalid_decision",
    "managed_stage_invalid_decision",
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

test("managed observations persist only normalized telemetry and capability snapshots", () => {
  const spawned = applyRuntimeEvents(snapshot(), workflow, managedEvents().slice(0, 4), managedRuntimeOptions);
  const observed = applyRuntimeEvents(spawned.snapshot, workflow, [{
    type: "managed_child_observed",
    run_id: "run:diagnose:1",
    status: "running",
    telemetry: {
      duration_ms: 125,
      error_count: 0,
      token_usage: { input: 10, output: 20, total: 30 },
      cost: { estimated_usd: 0.04, known: true },
    },
    capability_report: {
      host: "pi",
      capabilities: ["durable_session", "resume_session"],
      observed_at: now,
    },
    at: now,
  }]);

  assert.deepEqual(observed.snapshot.runtime_context_json.agent_runs?.["run:diagnose:1"].telemetry, {
    duration_ms: 125,
    error_count: 0,
    token_usage: { input: 10, output: 20, total: 30 },
    cost: { estimated_usd: 0.04, known: true },
  });
  assert.deepEqual(observed.snapshot.runtime_context_json.agent_runs?.["run:diagnose:1"].capability_report, {
    host: "pi",
    capabilities: ["durable_session", "resume_session"],
    observed_at: now,
  });
});

test("managed observations reject nested raw log material without persisting it", () => {
  const spawned = applyRuntimeEvents(snapshot(), workflow, managedEvents().slice(0, 4), managedRuntimeOptions);
  const rejected = applyRuntimeEvents(spawned.snapshot, workflow, [{
    type: "managed_child_observed",
    run_id: "run:diagnose:1",
    status: "running",
    telemetry: {
      duration_ms: 10,
      token_usage: { input: 1, nested: { log: "do not persist" } },
    } as never,
    at: now,
  }]);

  assert.equal(rejected.snapshot.runtime_context_json.agent_runs?.["run:diagnose:1"].status, "queued");
  assert.equal(rejected.snapshot.runtime_context_json.agent_runs?.["run:diagnose:1"].telemetry, undefined);
  assert.equal(rejected.history.length, 0);
  assert.deepEqual(rejected.operatorMessages.map((message) => message.code), ["managed_stage_invalid_observation"]);
});

test("managed decisions enforce the selected delegation depth policy", () => {
  const zeroDepthWorkflow = structuredClone(workflow);
  zeroDepthWorkflow.roles.implementation_root.delegation!.max_depth = 0;
  const zeroDepth = applyRuntimeEvents(snapshot(), zeroDepthWorkflow, [managedEvents()[0], {
    ...managedEvents()[1],
    decision: rootDecisionWithTasks([
      delegatedTask("root", []),
      delegatedTask("child", ["root"]),
    ]),
  }], managedRuntimeOptions);

  const depthTwoWorkflow = structuredClone(workflow);
  depthTwoWorkflow.roles.implementation_root.delegation!.max_depth = 2;
  const depthTwo = applyRuntimeEvents(snapshot(), depthTwoWorkflow, [managedEvents()[0], {
    ...managedEvents()[1],
    decision: rootDecisionWithTasks([
      delegatedTask("root", []),
      delegatedTask("child", ["root"]),
      delegatedTask("grandchild", ["child"]),
    ]),
  }], managedRuntimeOptions);

  assert.equal(zeroDepth.snapshot.runtime_context_json.managed_tasks, undefined);
  assert.deepEqual(zeroDepth.operatorMessages.map((message) => message.code), ["managed_stage_invalid_decision"]);
  assert.equal(depthTwo.snapshot.runtime_context_json.managed_tasks?.grandchild.depends_on[0], "child");
  assert.equal(depthTwo.operatorMessages.length, 0);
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
  assert.throws(() => validateArtifactPayload({
    ...taskResultArtifact(),
    command_metadata: { Raw_Profile: "do not persist" },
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

test("managed cancellation preserves terminal state and requires paired task-run identity", () => {
  const events = managedEvents();
  const spawned = applyRuntimeEvents(snapshot(), workflow, events.slice(0, 4), managedRuntimeOptions);
  const cancellation = {
    type: "managed_stage_cancelled" as const,
    stage_session_id: "stage:123:implementation:1",
    root_session_id: "pi-root",
    root_generation: 1,
    task_id: "diagnose",
    run_id: "run:diagnose:1",
    at: now,
  };
  const cancelled = applyRuntimeEvents(spawned.snapshot, workflow, [cancellation]);
  const replay = applyRuntimeEvents(cancelled.snapshot, workflow, [cancellation]);
  const mismatchedSnapshot = structuredClone(spawned.snapshot);
  mismatchedSnapshot.runtime_context_json.agent_runs!["run:diagnose:1"].task_id = "different-task";
  const mismatched = applyRuntimeEvents(mismatchedSnapshot, workflow, [cancellation]);
  const completed = applyRuntimeEvents(snapshot(), workflow, events, managedRuntimeOptions);
  const terminal = applyRuntimeEvents(completed.snapshot, workflow, [cancellation]);
  const wholeStage = applyRuntimeEvents(spawned.snapshot, workflow, [{
    type: "managed_stage_cancelled",
    stage_session_id: "stage:123:implementation:1",
    root_session_id: "pi-root",
    root_generation: 1,
    at: now,
  }]);
  const wholeStageReplay = applyRuntimeEvents(wholeStage.snapshot, workflow, [{
    type: "managed_stage_cancelled",
    stage_session_id: "stage:123:implementation:1",
    root_session_id: "pi-root",
    root_generation: 1,
    at: now,
  }]);

  assert.equal(cancelled.snapshot.runtime_context_json.managed_tasks?.diagnose.status, "cancelled");
  assert.equal(cancelled.snapshot.runtime_context_json.agent_runs?.["run:diagnose:1"].status, "cancelled");
  assert.equal(replay.history.length, 0);
  assert.equal(replay.operatorMessages.length, 0);
  assert.equal(mismatched.snapshot.runtime_context_json.managed_tasks?.diagnose.status, "queued");
  assert.equal(mismatched.snapshot.runtime_context_json.agent_runs?.["run:diagnose:1"].status, "queued");
  assert.equal(mismatched.history.length, 0);
  assert.deepEqual(mismatched.operatorMessages.map((message) => message.code), ["managed_stage_identity_mismatch"]);
  assert.equal(terminal.snapshot.runtime_context_json.managed_tasks?.diagnose.status, "result_received");
  assert.equal(terminal.snapshot.runtime_context_json.agent_runs?.["run:diagnose:1"].status, "succeeded");
  assert.equal(terminal.history.length, 0);
  assert.deepEqual(terminal.operatorMessages.map((message) => message.code), ["managed_stage_invalid_child_state"]);
  assert.equal(wholeStage.snapshot.runtime_context_json.stage_sessions?.implementation.status, "blocked");
  assert.equal(wholeStageReplay.history.length, 0);
  assert.equal(wholeStageReplay.operatorMessages.length, 0);
});

test("later delegate decisions cannot replace current-session task ids", () => {
  const events = managedEvents();
  const started = applyRuntimeEvents(snapshot(), workflow, events.slice(0, 5), managedRuntimeOptions);
  const collision = applyRuntimeEvents(started.snapshot, workflow, [{
    ...events[1],
    decision: rootDecisionWithIdentity("decision:implementation:2", 2),
  }], managedRuntimeOptions);

  assert.equal(collision.snapshot.runtime_context_json.stage_sessions?.implementation.decision_round, 1);
  assert.equal(collision.snapshot.runtime_context_json.managed_tasks?.diagnose.status, "running");
  assert.equal(collision.snapshot.runtime_context_json.agent_runs?.["run:diagnose:1"].status, "running");
  assert.equal(collision.history.length, 0);
  assert.deepEqual(collision.operatorMessages.map((message) => message.code), ["managed_stage_invalid_decision"]);
});

test("mutable managed events no-op only for exact projected targets", () => {
  const created = applyRuntimeEvents(snapshot(), workflow, [managedEvents()[0]]);
  const suspendEvent = {
    type: "managed_stage_root_suspended" as const,
    stage_session_id: "stage:123:implementation:1",
    root_session_id: "pi-root",
    root_generation: 1,
    root_session_status: "resumable" as const,
    at: now,
  };
  const suspended = applyRuntimeEvents(created.snapshot, workflow, [suspendEvent]);
  const suspendReplay = applyRuntimeEvents(suspended.snapshot, workflow, [suspendEvent]);
  const resumeEvent = {
    type: "managed_stage_root_resumed" as const,
    stage_session_id: "stage:123:implementation:1",
    root_session_id: "pi-root",
    root_generation: 1,
    at: now,
  };
  const resumed = applyRuntimeEvents(suspended.snapshot, workflow, [resumeEvent]);
  const resumeReplay = applyRuntimeEvents(resumed.snapshot, workflow, [resumeEvent]);
  const assessmentEvent = {
    type: "managed_root_assessed" as const,
    stage_session_id: "stage:123:implementation:1",
    root_session_id: "pi-root",
    root_generation: 1,
    assessment_id: "assessment:ready",
    at: now,
  };
  const assessed = applyRuntimeEvents(resumed.snapshot, workflow, [assessmentEvent]);
  const assessmentReplay = applyRuntimeEvents(assessed.snapshot, workflow, [assessmentEvent]);
  const barrierEvent = {
    type: "managed_stage_barrier" as const,
    stage_session_id: "stage:123:implementation:1",
    root_session_id: "pi-root",
    root_generation: 1,
    blockers: ["active_run:diagnose"],
    at: now,
  };
  const barrier = applyRuntimeEvents(assessed.snapshot, workflow, [barrierEvent]);
  const barrierReplay = applyRuntimeEvents(barrier.snapshot, workflow, [barrierEvent]);
  const divergentBarrierReplay = applyRuntimeEvents(barrier.snapshot, workflow, [{
    ...barrierEvent,
    at: "2026-07-11T10:02:00.000Z",
  }]);
  const updatedBarrier = applyRuntimeEvents(barrier.snapshot, workflow, [{
    ...barrierEvent,
    blockers: ["active_run:follow-up"],
    at: "2026-07-11T10:01:00.000Z",
  }]);
  const reconciliationEvent = {
    type: "managed_stage_reconciled" as const,
    stage_session_id: "stage:123:implementation:1",
    root_session_id: "pi-root",
    root_generation: 1,
    root_session_status: "unknown" as const,
    at: now,
  };
  const reconciled = applyRuntimeEvents(barrier.snapshot, workflow, [reconciliationEvent]);
  const reconciliationReplay = applyRuntimeEvents(reconciled.snapshot, workflow, [reconciliationEvent]);
  const divergentBarrierAfterReconciliation = applyRuntimeEvents(reconciled.snapshot, workflow, [{
    ...barrierEvent,
    at: "2026-07-11T10:03:00.000Z",
  }]);
  const replacementEvent = {
    type: "managed_stage_root_replaced" as const,
    stage_session_id: "stage:123:implementation:1",
    root_session_id: "pi-root",
    root_generation: 1,
    replacement_root_session_id: "pi-root-2",
    replacement_session_file: "/sessions/root-2.jsonl",
    replacement_root_generation: 2,
    reason: "context_replacement",
    at: now,
  };
  const replaced = applyRuntimeEvents(created.snapshot, workflow, [replacementEvent]);
  const replacementReplay = applyRuntimeEvents(replaced.snapshot, workflow, [replacementEvent]);
  const observed = applyRuntimeEvents(snapshot(), workflow, managedEvents().slice(0, 4), managedRuntimeOptions);
  const observationEvent = {
    type: "managed_child_observed" as const,
    run_id: "run:diagnose:1",
    status: "running" as const,
    telemetry: { duration_ms: 12, token_usage: { input: 2, output: 3 } },
    at: now,
  };
  const observation = applyRuntimeEvents(observed.snapshot, workflow, [observationEvent]);
  const observationReplay = applyRuntimeEvents(observation.snapshot, workflow, [observationEvent]);
  const laterObservation = applyRuntimeEvents(observation.snapshot, workflow, [{
    ...observationEvent,
    at: "2026-07-11T10:01:00.000Z",
  }]);

  for (const [name, replay] of [["suspend", suspendReplay], ["resume", resumeReplay], ["assessment", assessmentReplay], ["barrier", barrierReplay], ["reconciliation", reconciliationReplay], ["replacement", replacementReplay], ["observation", observationReplay]] as const) {
    assert.equal(replay.history.length, 0);
    assert.equal(replay.operatorMessages.length, 0, name);
  }
  assert.deepEqual(divergentBarrierReplay.snapshot, barrier.snapshot);
  assert.equal(divergentBarrierReplay.history.length, 0);
  assert.deepEqual(divergentBarrierReplay.operatorMessages.map((message) => message.code), ["managed_stage_identity_mismatch"]);
  assert.deepEqual(divergentBarrierAfterReconciliation.snapshot, reconciled.snapshot);
  assert.equal(divergentBarrierAfterReconciliation.history.length, 0);
  assert.deepEqual(divergentBarrierAfterReconciliation.operatorMessages.map((message) => message.code), ["managed_stage_identity_mismatch"]);
  assert.equal(updatedBarrier.history.length, 1);
  assert.deepEqual(updatedBarrier.snapshot.runtime_context_json.stage_sessions?.implementation.barrier_blockers, ["active_run:follow-up"]);
  assert.equal(laterObservation.history.length, 1);
});

test("managed correction replays use an opaque action fingerprint", () => {
  const started = applyRuntimeEvents(snapshot(), workflow, managedEvents().slice(0, 5), managedRuntimeOptions);
  const correction = {
    type: "managed_root_corrected" as const,
    stage_session_id: "stage:123:implementation:1",
    root_session_id: "pi-root",
    root_generation: 1,
    actions: [{
      task_id: "diagnose",
      target_run_id: "run:diagnose:1",
      mode: "resume" as const,
      reason: "resume_child",
      required_corrections: ["continue"],
      evidence_refs: ["evidence:diagnose:1"],
    }],
    at: now,
  };
  const corrected = applyRuntimeEvents(started.snapshot, workflow, [correction]);
  const replay = applyRuntimeEvents(corrected.snapshot, workflow, [correction]);
  const conflict = applyRuntimeEvents(corrected.snapshot, workflow, [{
    ...correction,
    actions: [{ ...correction.actions[0], reason: "replace_child" }],
  }]);

  assert.match(String(corrected.snapshot.runtime_context_json.stage_sessions?.implementation.correction_fingerprint), /^[a-f0-9]{64}$/);
  assert.equal(replay.history.length, 0);
  assert.equal(replay.operatorMessages.length, 0);
  assert.equal(conflict.history.length, 0);
  assert.deepEqual(conflict.operatorMessages.map((message) => message.code), ["managed_stage_invalid_correction"]);
});

test("managed event envelope strings are normalized before persistence", () => {
  const unsafeRoot = applyRuntimeEvents(snapshot(), workflow, [{
    ...managedEvents()[0],
    root_session_id: "sk-abcdefghijklmnopqrstuvwxyz0123456789",
  }]);
  const ready = applyRuntimeEvents(snapshot(), workflow, managedEvents().slice(0, 3), managedRuntimeOptions);
  const unsafeChild = applyRuntimeEvents(ready.snapshot, workflow, [{
    ...managedEvents()[3],
    session_file: "/sessions/" + "x".repeat(2_000),
  }]);

  assert.equal(unsafeRoot.snapshot.runtime_context_json.stage_sessions, undefined);
  assert.equal(unsafeRoot.history.length, 0);
  assert.deepEqual(unsafeRoot.operatorMessages.map((message) => message.code), ["managed_stage_invalid_durable_fields"]);
  assert.equal(unsafeChild.snapshot.runtime_context_json.agent_runs, undefined);
  assert.equal(unsafeChild.snapshot.runtime_context_json.managed_tasks?.diagnose.status, "ready");
  assert.equal(unsafeChild.history.length, 0);
  assert.deepEqual(unsafeChild.operatorMessages.map((message) => message.code), ["managed_stage_invalid_durable_fields"]);
});

test("managed result and mutable event replays require their exact fingerprints", () => {
  const events = managedEvents();
  const completed = applyRuntimeEvents(snapshot(), workflow, events, managedRuntimeOptions);
  const divergentResult = applyRuntimeEvents(completed.snapshot, workflow, [{
    ...events[5],
    result: { ...taskResultArtifact(), summary: "Different compact result body" },
  }]);
  const planned = applyRuntimeEvents(snapshot(), workflow, events.slice(0, 2), managedRuntimeOptions);
  const ready = applyRuntimeEvents(planned.snapshot, workflow, [events[2]], managedRuntimeOptions);
  const divergentReady = applyRuntimeEvents(ready.snapshot, workflow, [{ ...events[2], at: "2026-07-11T10:01:00.000Z" }]);
  const spawned = applyRuntimeEvents(snapshot(), workflow, events.slice(0, 4), managedRuntimeOptions);
  const cancellation = {
    type: "managed_stage_cancelled" as const,
    stage_session_id: "stage:123:implementation:1",
    root_session_id: "pi-root",
    root_generation: 1,
    task_id: "diagnose",
    run_id: "run:diagnose:1",
    at: now,
  };
  const cancelled = applyRuntimeEvents(spawned.snapshot, workflow, [cancellation]);
  const divergentCancellation = applyRuntimeEvents(cancelled.snapshot, workflow, [{
    ...cancellation,
    at: "2026-07-11T10:01:00.000Z",
  }]);
  const created = applyRuntimeEvents(snapshot(), workflow, [events[0]]);
  const suspension = {
    type: "managed_stage_root_suspended" as const,
    stage_session_id: "stage:123:implementation:1",
    root_session_id: "pi-root",
    root_generation: 1,
    root_session_status: "resumable" as const,
    at: now,
  };
  const suspended = applyRuntimeEvents(created.snapshot, workflow, [suspension]);
  const divergentSuspend = applyRuntimeEvents(suspended.snapshot, workflow, [{
    ...suspension,
    at: "2026-07-11T10:01:00.000Z",
  }]);

  assert.equal(divergentResult.history.length, 0);
  assert.deepEqual(divergentResult.operatorMessages.map((message) => message.code), ["managed_stage_invalid_child_state"]);
  assert.equal(divergentReady.history.length, 0);
  assert.deepEqual(divergentReady.operatorMessages.map((message) => message.code), ["managed_stage_invalid_child_state"]);
  assert.equal(divergentCancellation.history.length, 0);
  assert.deepEqual(divergentCancellation.operatorMessages.map((message) => message.code), ["managed_stage_invalid_child_state"]);
  assert.equal(divergentSuspend.history.length, 0);
  assert.deepEqual(divergentSuspend.operatorMessages.map((message) => message.code), ["managed_stage_identity_mismatch"]);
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
      task_workspace_path: "/workspace/runtime/stage-123-implementation-1",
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

function rootDecisionWithIdentity(decisionId: string, decisionRound: number) {
  const decision = rootDecision();
  decision.decision_id = decisionId;
  decision.decision_round = decisionRound;
  return decision;
}

function rootDecisionWithTasks(tasks: ReturnType<typeof rootDecision>["tasks"]) {
  const decision = rootDecision();
  decision.tasks = tasks;
  return decision;
}

function delegatedTask(taskId: string, dependsOn: string[]) {
  return {
    ...rootDecision().tasks[0],
    task_id: taskId,
    title: taskId,
    depends_on: dependsOn,
  };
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
