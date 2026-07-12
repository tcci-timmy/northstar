import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type {
  ManagedAgentHostAdapter,
  ManagedHostChildHandle,
  ManagedHostSessionHandle,
} from "../../src/adapters/host/managed-agent.ts";
import {
  ManagedStageSupervisor,
  nextManagedStageCommand,
} from "../../src/orchestrator/managed-stage-supervisor.ts";
import { newIssueSnapshot } from "../../src/runtime/state-machine.ts";
import { SqliteControlPlaneStore } from "../../src/runtime/store.ts";
import type {
  ManagedTask,
  ManagedTaskStatus,
  RootDecision,
} from "../../src/types/managed-agent.ts";
import type { WorkflowDefinition } from "../../src/types/workflow.ts";

const now = "2026-07-12T10:00:00.000Z";
const workflowDigest = "a".repeat(64);
const rootRoleDigest = "b".repeat(64);
const profileDigest = "c".repeat(64);
const rolePolicy = {
  roleName: "implementation_root",
  allowedProfiles: ["scout", "tester", "implementer"],
  maxTasks: 8,
  maxParallel: 4,
  maxDepth: 1 as const,
};

test("supervisor plans one root turn for a stage without a root", () => {
  const command = nextManagedStageCommand({
    snapshot: newIssueSnapshot("github:123", { lifecycle_state: "running", stage_cursor: "implementation" }),
    stage: "implementation",
    role: rolePolicy,
    availableChildSlots: 8,
  });
  assert.deepEqual(command, {
    type: "create_root",
    issueId: "github:123",
    stage: "implementation",
    roleName: "implementation_root",
    idempotencyKey: "managed-root:github:123:implementation:1",
  });
});

test("supervisor plans only dependency-ready children within capacity", () => {
  const snapshot = newIssueSnapshot("github:123", {
    lifecycle_state: "running",
    stage_cursor: "implementation",
    current_session_id: "pi-root",
    runtime_context_json: {
      stage_cursor: "implementation",
      stage_sessions: {
        implementation: {
          stage_session_id: "stage:github:123:implementation:1",
          stage: "implementation",
          role_name: "implementation_root",
          root_session_id: "pi-root",
          root_session_file: "/sessions/pi-root.jsonl",
          workflow_id: "software-development",
          workflow_version: "3.0",
          workflow_digest: workflowDigest,
          root_role_digest: rootRoleDigest,
          status: "waiting_children",
          generation: 1,
          decision_round: 1,
          correction_round: 0,
          task_ids: ["diagnose", "test-plan", "implement"],
        },
      },
      managed_tasks: {
        diagnose: planningTask("diagnose", [], "ready", "scout"),
        "test-plan": planningTask("test-plan", [], "ready", "tester"),
        implement: planningTask("implement", ["diagnose", "test-plan"], "planned", "implementer"),
      },
      agent_runs: {},
    },
  });
  const command = nextManagedStageCommand({ snapshot, stage: "implementation", role: rolePolicy, availableChildSlots: 2 });
  assert.equal(command.type, "fork_children");
  if (command.type !== "fork_children") return;
  assert.deepEqual(command.taskIds, ["diagnose", "test-plan"]);
});

test("reconcile commits root planning before the host effect and persists trusted revision ids afterward", async () => {
  await withStore(async (store) => {
    store.createIssue(issueSnapshot());
    let createInput: Parameters<ManagedAgentHostAdapter["createRoot"]>[0] | undefined;
    const host = hostAdapter({
      createRoot: async (input) => {
        createInput = input;
        assert.deepEqual(store.listHistory("github:123").map((entry) => entry.event_type), ["managed_command_planned"]);
        return rootHandle;
      },
    });
    const supervisor = supervisorFor(store, host);

    const result = await supervisor.reconcile("github:123");

    assert.equal(createInput?.prompt, "bounded root prompt");
    assert.equal(createInput?.stageSessionId, "stage:github:123:implementation:1");
    assert.equal(result.runtime_context_json.stage_sessions?.implementation.workflow_digest, workflowDigest);
    assert.equal(result.runtime_context_json.stage_sessions?.implementation.root_role_digest, rootRoleDigest);
    assert.deepEqual(store.listHistory("github:123").map((entry) => entry.event_type), [
      "managed_command_planned",
      "managed_stage_root_created",
    ]);
  });
});

test("constructor rejects incomplete trusted workflow revisions", async () => {
  await withStore(async (store) => {
    assert.throws(() => new ManagedStageSupervisor({
      ...supervisorInput(store, hostAdapter()),
      rootRoleDigests: {},
    }), /rootRoleDigests\.implementation_root/);
    assert.throws(() => new ManagedStageSupervisor({
      ...supervisorInput(store, hostAdapter()),
      profileDigests: { scout: profileDigest },
    }), /profileDigests\.tester/);
  });
});

test("reconcile passes the managed timeout and profile revisions into a valid root decision", async () => {
  await withStore(async (store) => {
    store.createIssue(issueSnapshot());
    const host = hostAdapter({
      runRootTurn: async () => ({
        sessionId: rootHandle.sessionId,
        decision: delegateDecision(300),
        startedAt: now,
        endedAt: now,
        telemetry: {},
      }),
    });
    const supervisor = supervisorFor(store, host);
    await supervisor.reconcile("github:123");

    const result = await supervisor.reconcile("github:123");

    assert.equal(result.runtime_context_json.managed_tasks?.diagnose.timeout_seconds, 300);
    assert.equal(result.runtime_context_json.managed_tasks?.diagnose.profile_digest, profileDigest);
    assert.equal(result.runtime_context_json.stage_sessions?.implementation.decision_round, 1);
  });
});

test("invalid terminating observations persist a stable rejection and retry without advancing", async () => {
  await withStore(async (store) => {
    store.createIssue(issueSnapshot());
    const host = hostAdapter({
      runRootTurn: async () => ({
        sessionId: "wrong-root",
        decision: delegateDecision(301),
        startedAt: now,
        endedAt: now,
        telemetry: {},
      }),
    });
    const supervisor = supervisorFor(store, host);
    await supervisor.reconcile("github:123");

    const result = await supervisor.reconcile("github:123");

    assert.equal(result.runtime_context_json.stage_cursor, "implementation");
    assert.equal(result.runtime_context_json.stage_sessions?.implementation.decision_round, 0);
    assert.equal(supervisorState(result).rootDecisionRetries["stage:github:123:implementation:1"], 1);
    const rejection = store.listHistory("github:123").find((entry) => entry.event_type === "root_decision_rejected");
    assert.equal(rejection?.payload.reason_code, "managed_root_decision_identity_invalid");
    assert.equal(store.listHistory("github:123").at(-1)?.event_type, "root_decision_rejected");
  });
});

for (const malformed of [
  { kind: "delegate", missing: "tasks" },
  { kind: "correct", missing: "actions" },
  { kind: "pass", missing: "assessment" },
  { kind: "blocked", missing: "retryable" },
] as const) {
  test(`schema-invalid ${malformed.kind} root decisions are rejected without throwing`, async () => {
    await withStore(async (store) => {
      store.createIssue(issueSnapshot());
      const decision = {
        schema_version: "1.0",
        artifact_kind: "root_decision",
        issue_number: 123,
        stage: "implementation",
        stage_session_id: "stage:github:123:implementation:1",
        observed_at: now,
        decision_id: `invalid-${malformed.kind}`,
        decision_round: 1,
        kind: malformed.kind,
      };
      const host = hostAdapter({
        runRootTurn: async () => ({
          sessionId: rootHandle.sessionId,
          decision: decision as unknown as RootDecision,
          startedAt: now,
          endedAt: now,
          telemetry: {},
        }),
      });
      const supervisor = supervisorFor(store, host);
      await supervisor.reconcile("github:123");

      const result = await supervisor.reconcile("github:123");

      assert.equal(result.runtime_context_json.stage_sessions?.implementation.decision_round, 0);
      assert.equal(supervisorState(result).rootDecisionRetries["stage:github:123:implementation:1"], 1);
      const rejection = store.listHistory("github:123").at(-1);
      assert.equal(rejection?.event_type, "root_decision_rejected");
      assert.equal(rejection?.payload.reason_code, "managed_root_decision_schema_invalid");
    });
  });
}

test("cancel persists planned and cancelled state before aborting the host tree", async () => {
  await withStore(async (store) => {
    store.createIssue(issueSnapshot());
    const host = hostAdapter({
      abortTree: async () => {
        assert.equal(store.getIssue("github:123").runtime_context_json.stage_sessions?.implementation.status, "blocked");
        assert.deepEqual(store.listHistory("github:123").slice(-2).map((entry) => entry.event_type), [
          "managed_command_planned",
          "managed_stage_cancelled",
        ]);
        return { root: { ...rootHandle, executionStatus: "terminated" }, children: [], observedAt: now };
      },
    });
    const supervisor = supervisorFor(store, host);
    await supervisor.reconcile("github:123");

    const result = await supervisor.cancel("github:123", "operator_cancel");

    assert.equal(result.runtime_context_json.stage_sessions?.implementation.status, "blocked");
    assert.equal(store.listHistory("github:123").at(-1)?.event_type, "managed_stage_reconciled");
  });
});

test("cancel intent survives a host abort failure", async () => {
  await withStore(async (store) => {
    store.createIssue(issueSnapshot());
    const host = hostAdapter({
      abortTree: async () => { throw new Error("abort unavailable"); },
    });
    const supervisor = supervisorFor(store, host);
    await supervisor.reconcile("github:123");

    await assert.rejects(supervisor.cancel("github:123", "operator_cancel"), /abort unavailable/);

    assert.equal(store.getIssue("github:123").runtime_context_json.stage_sessions?.implementation.status, "blocked");
    assert.equal(store.listHistory("github:123").at(-1)?.event_type, "managed_stage_cancelled");
    assert.deepEqual(nextManagedStageCommand({
      snapshot: store.getIssue("github:123"),
      stage: "implementation",
      role: rolePolicy,
      availableChildSlots: 4,
    }), { type: "none" });
  });
});

test("child observations are accepted in the Store and a valid root pass advances the workflow", async () => {
  await withStore(async (store) => {
    store.createIssue(issueSnapshot());
    let rootTurns = 0;
    let childPrompt = "";
    const child: ManagedHostChildHandle = {
      ...rootHandle,
      sessionId: "pi-child",
      sessionFile: "/sessions/pi-child.jsonl",
      runId: "run:diagnose:1",
      taskId: "diagnose",
      parentSessionId: rootHandle.sessionId,
    };
    const host = hostAdapter({
      runRootTurn: async () => ({
        sessionId: rootHandle.sessionId,
        decision: rootTurns++ === 0 ? delegateDecision(300) : passDecision(),
        startedAt: now,
        endedAt: now,
        telemetry: {},
      }),
      forkChildren: async () => {
        assert.deepEqual(store.listHistory("github:123").slice(-2).map((entry) => entry.event_type), [
          "managed_command_planned",
          "managed_task_ready",
        ]);
        return [child];
      },
      runChildTurn: async (input) => {
        childPrompt = input.prompt;
        assert.equal(store.listHistory("github:123").at(-1)?.event_type, "managed_command_planned");
        return {
          sessionId: child.sessionId,
          runId: child.runId,
          result: {
            schema_version: "1.0",
            artifact_kind: "task_result",
            issue_number: 123,
            stage: "implementation",
            stage_session_id: "stage:github:123:implementation:1",
            observed_at: now,
            task_id: "diagnose",
            run_id: child.runId,
            profile: "scout",
            status: "succeeded",
            summary: "Diagnosis complete",
            evidence_refs: ["managed-task-result:run:diagnose:1:1"],
          },
          startedAt: now,
          endedAt: now,
          telemetry: { duration_ms: 25 },
        };
      },
    });
    const supervisor = supervisorFor(store, host);

    await supervisor.reconcile("github:123");
    await supervisor.reconcile("github:123");
    await supervisor.reconcile("github:123");
    const childResult = await supervisor.reconcile("github:123");
    const completed = await supervisor.reconcile("github:123");

    assert.equal(childPrompt, "bounded child prompt:diagnose");
    assert.equal(childResult.runtime_context_json.managed_tasks?.diagnose.status, "accepted");
    assert.equal(childResult.runtime_context_json.agent_runs?.[child.runId].telemetry?.duration_ms, 25);
    assert.equal(completed.runtime_context_json.stage_sessions?.implementation.status, "completed");
    assert.equal(completed.runtime_context_json.stage_cursor, "done");
    assert.equal(completed.lifecycle_state, "verified");
    assert.equal(store.listHistory("github:123").at(-1)?.event_type, "managed_stage_completed");
  });
});

function planningTask(taskId: string, dependsOn: string[], status: ManagedTaskStatus, profile: string): ManagedTask {
  return {
    task_id: taskId,
    stage_session_id: "stage:github:123:implementation:1",
    stage: "implementation",
    title: taskId,
    objective: `Complete ${taskId}`,
    profile,
    profile_digest: profileDigest,
    required: true,
    depends_on: dependsOn,
    read_scope: ["src", "tests"],
    write_scope: [],
    workspace_mode: "read_only",
    expected_result: "task_result",
    max_attempts: 2,
    max_correction_rounds: 3,
    timeout_seconds: 300,
    status,
  };
}

function issueSnapshot() {
  return newIssueSnapshot("github:123", {
    lifecycle_state: "running",
    stage_cursor: "implementation",
    worktree_path: "/workspace/project",
    runtime_context_json: {
      stage_cursor: "implementation",
      issue_packet: { issue_number: 123 },
    },
  });
}

function delegateDecision(timeoutSeconds: number): RootDecision {
  return {
    schema_version: "1.0",
    artifact_kind: "root_decision",
    issue_number: 123,
    stage: "implementation",
    stage_session_id: "stage:github:123:implementation:1",
    observed_at: now,
    decision_id: "decision-1",
    decision_round: 1,
    kind: "delegate",
    tasks: [{
      task_id: "diagnose",
      title: "Diagnose",
      objective: "Inspect the implementation",
      profile: "scout",
      required: true,
      depends_on: [],
      read_scope: ["src", "tests"],
      write_scope: [],
      timeout_seconds: timeoutSeconds,
      expected_result: "task_result",
    }],
  };
}

function passDecision(): RootDecision {
  const artifactId = "managed-task-result:run:diagnose:1:1";
  return {
    schema_version: "1.0",
    artifact_kind: "root_decision",
    issue_number: 123,
    stage: "implementation",
    stage_session_id: "stage:github:123:implementation:1",
    observed_at: now,
    decision_id: "decision-2",
    decision_round: 2,
    kind: "pass",
    assessment: {
      assessment_id: "assessment-1",
      requirements: [{ id: "implementation", status: "pass", evidence_refs: [artifactId] }],
      task_results_reviewed: ["diagnose"],
      unresolved_defects: [],
      risk_summary: "low",
      recommendation: "advance",
    },
    stage_artifact: {
      artifact_kind: "implementation_result",
      status: "ready_for_verification",
      summary: "Implementation is ready",
      evidence_refs: [artifactId],
    },
  };
}

const rootHandle: ManagedHostSessionHandle = {
  host: "pi",
  sessionId: "pi-root",
  sessionFile: "/sessions/pi-root.jsonl",
  sessionStatus: "resumable",
  executionStatus: "idle",
};

function hostAdapter(overrides: Partial<ManagedAgentHostAdapter> = {}): ManagedAgentHostAdapter {
  const child: ManagedHostChildHandle = {
    ...rootHandle,
    sessionId: "pi-child",
    sessionFile: "/sessions/pi-child.jsonl",
    runId: "run:diagnose:1",
    taskId: "diagnose",
    parentSessionId: rootHandle.sessionId,
  };
  return {
    capabilities: () => ["durable_session", "fork_child", "structured_decision"],
    createRoot: async () => rootHandle,
    runRootTurn: async () => ({ sessionId: rootHandle.sessionId, decision: delegateDecision(300), startedAt: now, endedAt: now, telemetry: {} }),
    forkChildren: async () => [child],
    runChildTurn: async () => { throw new Error("unexpected child turn"); },
    resumeSession: async () => { throw new Error("unexpected resume"); },
    inspectTree: async () => ({ root: rootHandle, children: [], observedAt: now }),
    abortTree: async () => ({ root: rootHandle, children: [], observedAt: now }),
    ...overrides,
  };
}

function supervisorFor(store: SqliteControlPlaneStore, host: ManagedAgentHostAdapter): ManagedStageSupervisor {
  return new ManagedStageSupervisor(supervisorInput(store, host));
}

function supervisorInput(store: SqliteControlPlaneStore, host: ManagedAgentHostAdapter) {
  return {
    store,
    host,
    workflow,
    now: () => now,
    managedChildTimeoutSeconds: 300,
    workflowDigest,
    rootRoleDigests: { implementation_root: rootRoleDigest },
    profileDigests: { scout: profileDigest, tester: "d".repeat(64), implementer: "e".repeat(64) },
    workingDirectory: "/workspace/project",
    rootPrompt: "bounded root prompt",
    rootCorrectionPrompt: "bounded root correction prompt",
    childPrompt: (task) => `bounded child prompt:${task.task_id}`,
    childCorrectionPrompt: (task) => `bounded child correction prompt:${task.task_id}`,
    decisionRetryAttempts: 2,
  };
}

const workflow: WorkflowDefinition = {
  id: "software-development",
  version: "3.0",
  roles: {
    implementation_root: {
      run_mode: "managed_root",
      agent: "pi",
      model: "test-model",
      load_skills: ["implement"],
      decision_artifact: "root_decision",
      timeout_seconds: 600,
      delegation: {
        strategy: "root_planned",
        allowed_profiles: ["scout", "tester", "implementer"],
        max_tasks: 8,
        max_parallel: 4,
        max_depth: 1,
        max_correction_rounds: 3,
        required_outcomes: ["implementation"],
      },
      session_policy: { resume: "preferred", compact_before_replace: true },
    },
  },
  stages: {
    implementation: { lifecycle_state: "running", role: "implementation_root", on_pass: "done" },
    done: { lifecycle_state: "verified", role: "implementation_root" },
  },
  agent_profiles: {
    scout: { model: "test-model", tools: ["read"], workspace_mode: "read_only" },
    tester: { model: "test-model", tools: ["read", "test"], workspace_mode: "read_only" },
    implementer: { model: "test-model", tools: ["read", "write"], workspace_mode: "isolated_worktree" },
  },
  artifact_schemas: {
    root_decision: { required_fields: ["schema_version", "artifact_kind", "issue_number", "stage", "stage_session_id", "observed_at", "decision_id", "decision_round", "kind"] },
    task_result: { required_fields: ["schema_version", "artifact_kind", "issue_number", "stage", "stage_session_id", "observed_at", "task_id", "run_id", "profile", "status", "summary", "evidence_refs"] },
  },
};

async function withStore(run: (store: SqliteControlPlaneStore) => Promise<void>): Promise<void> {
  const directory = mkdtempSync(join(tmpdir(), "northstar-managed-supervisor-"));
  const store = SqliteControlPlaneStore.open(join(directory, "control-plane.db"));
  try {
    await run(store);
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

function supervisorState(snapshot: ReturnType<typeof issueSnapshot>): {
  rootDecisionRetries: Record<string, number>;
} {
  return snapshot.runtime_context_json.managed_supervisor as {
    rootDecisionRetries: Record<string, number>;
  };
}
