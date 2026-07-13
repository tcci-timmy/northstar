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

test("reconcile starts the first workflow stage when intake has not set a cursor", async () => {
  await withStore(async (store) => {
    store.createIssue(newIssueSnapshot("github:123", {
      lifecycle_state: "ready",
      runtime_context_json: { issue_packet: { issue_number: 123 } },
    }));

    const result = await supervisorFor(store, hostAdapter()).reconcile("github:123");

    assert.equal(result.runtime_context_json.stage_cursor, "implementation");
    assert.equal(result.runtime_context_json.stage_sessions?.implementation.root_session_id, "pi-root");
    assert.deepEqual(store.listHistory("github:123").map((entry) => entry.event_type), [
      "managed_command_planned",
      "owner_lease_acquired",
      "managed_stage_root_created",
    ]);
  });
});

test("a resumed root epoch creates a new stage identity and generation", async () => {
  await withStore(async (store) => {
    store.createIssue(newIssueSnapshot("github:123", {
      lifecycle_state: "ready",
      runtime_context_json: { managed_root_epoch: 2, issue_packet: { issue_number: 123 } },
    }));
    let stageSessionId = "";
    const supervisor = supervisorFor(store, hostAdapter({
      prepareRoot: async (input) => {
        stageSessionId = input.stageSessionId;
        return rootHandle;
      },
    }));

    const result = await supervisor.reconcile("github:123");

    assert.equal(stageSessionId, "stage:github:123:implementation:2");
    assert.equal(result.runtime_context_json.stage_sessions?.implementation.generation, 2);
    assert.equal(result.runtime_context_json.owner_lease?.generation, 2);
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

test("a blocked prerequisite gives the root a chance to correct before deadlocking", () => {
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
          task_ids: ["blocked", "dependent"],
        },
      },
      managed_tasks: {
        blocked: planningTask("blocked", [], "blocked", "implementer"),
        dependent: planningTask("dependent", ["blocked"], "planned", "implementer"),
      },
      agent_runs: {},
    },
  });

  assert.deepEqual(nextManagedStageCommand({ snapshot, stage: "implementation", role: rolePolicy, availableChildSlots: 2 }), {
    type: "run_root_turn",
    stageSessionId: "stage:github:123:implementation:1",
    idempotencyKey: "managed-root-turn:stage:github:123:implementation:1:2",
  });
});

test("resume-first recovery inspects, resumes, or replaces from durable session status", () => {
  const snapshot = newIssueSnapshot("github:123", {
    lifecycle_state: "ready",
    stage_cursor: "implementation",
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
          status: "suspended",
          generation: 1,
          decision_round: 2,
          correction_round: 0,
          task_ids: ["diagnose"],
          resume_requested: true,
          root_session_status: "unknown",
        },
      },
    },
  });

  const inspect = nextManagedStageCommand({ snapshot, stage: "implementation", role: rolePolicy, availableChildSlots: 4 });
  assert.equal(inspect.type, "inspect_tree");

  snapshot.runtime_context_json.stage_sessions!.implementation.root_session_status = "resumable";
  const resume = nextManagedStageCommand({ snapshot, stage: "implementation", role: rolePolicy, availableChildSlots: 4 });
  assert.equal(resume.type, "resume_root");

  snapshot.runtime_context_json.stage_sessions!.implementation.status = "lost";
  snapshot.runtime_context_json.stage_sessions!.implementation.root_session_status = "missing";
  const replace = nextManagedStageCommand({ snapshot, stage: "implementation", role: rolePolicy, availableChildSlots: 4 });
  assert.equal(replace.type, "replace_root");
  if (replace.type !== "replace_root") return;
  assert.equal(replace.replacementGeneration, 2);
  assert.equal(replace.reason, "session_missing");
});

test("replacement reserves and owns a new root only after durable replacement state", async () => {
  await withStore(async (store) => {
    const snapshot = issueSnapshot();
    snapshot.lifecycle_state = "ready";
    snapshot.current_session_id = undefined;
    snapshot.runtime_context_json.owner_lease = undefined;
    snapshot.runtime_context_json.stage_sessions = {
      implementation: {
        stage_session_id: "stage:github:123:implementation:1",
        stage: "implementation",
        role_name: "implementation_root",
        root_session_id: "pi-root-old",
        root_session_file: "/sessions/pi-root-old.jsonl",
        workflow_id: "software-development",
        workflow_version: "3.0",
        workflow_digest: workflowDigest,
        root_role_digest: rootRoleDigest,
        status: "lost",
        generation: 1,
        decision_round: 2,
        correction_round: 1,
        task_ids: [],
        resume_requested: true,
        root_session_status: "missing",
      },
    };
    store.createIssue(snapshot);
    const replacement: ManagedHostSessionHandle = {
      ...rootHandle,
      sessionId: "pi-root-new",
      sessionFile: "/sessions/pi-root-new.jsonl",
    };
    const host = hostAdapter({
      prepareRoot: async () => replacement,
      activateRoot: async (input) => {
        const current = store.getIssue("github:123");
        assert.equal(current.runtime_context_json.stage_sessions?.implementation.generation, 2);
        assert.equal(current.runtime_context_json.stage_sessions?.implementation.replaced_session_id, "pi-root-old");
        assert.equal(current.runtime_context_json.owner_lease?.root_session_id, "pi-root-new");
        return input.root;
      },
    });
    const supervisor = supervisorFor(store, host);

    const result = await supervisor.reconcile("github:123");

    assert.equal(result.runtime_context_json.stage_sessions?.implementation.root_session_id, "pi-root-new");
    assert.equal(result.runtime_context_json.stage_sessions?.implementation.generation, 2);
    assert.equal(result.runtime_context_json.stage_sessions?.implementation.replaced_session_id, "pi-root-old");
    assert.equal(result.runtime_context_json.owner_lease?.generation, 2);
    assert.deepEqual(store.listHistory("github:123").map((entry) => entry.event_type), [
      "managed_command_planned",
      "managed_stage_root_replaced",
      "owner_lease_acquired",
    ]);
  });
});

test("concurrent root creation reserves global capacity before the host effect completes", async () => {
  await withStore(async (store) => {
    store.createIssue(issueSnapshot());
    const secondIssue = issueSnapshot();
    secondIssue.issue_id = "github:124";
    secondIssue.runtime_context_json.issue_packet = { issue_number: 124 };
    store.createIssue(secondIssue);
    let releaseCreate!: () => void;
    let signalStarted!: () => void;
    const started = new Promise<void>((resolve) => { signalStarted = resolve; });
    const gate = new Promise<void>((resolve) => { releaseCreate = resolve; });
    const host = hostAdapter({
      activateRoot: async (input) => {
        signalStarted();
        await gate;
        return input.root;
      },
    });
    const supervisor = new ManagedStageSupervisor({
      ...supervisorInput(store, host),
      maxActiveRoots: 1,
    });

    const first = supervisor.reconcile("github:123");
    await started;
    const blocked = await supervisor.reconcile("github:124");
    releaseCreate();
    await first;

    assert.equal(blocked.runtime_context_json.stage_sessions?.implementation, undefined);
    assert.equal(store.listHistory("github:124").length, 0);
  });
});

test("runtime assigns distinct stage directories instead of inheriting an ambient repository checkout", async () => {
  await withStore(async (store) => {
    store.createIssue(issueSnapshot());
    const secondIssue = issueSnapshot();
    secondIssue.issue_id = "github:124";
    secondIssue.runtime_context_json.issue_packet = { issue_number: 124 };
    store.createIssue(secondIssue);
    const workingDirectories = new Map<string, string>();
    const host = hostAdapter({
      prepareRoot: async (input) => {
        workingDirectories.set(input.issueId, input.workingDirectory);
        return { ...rootHandle, sessionId: `root-${input.issueNumber}`, sessionFile: `/sessions/root-${input.issueNumber}.jsonl` };
      },
    });
    const supervisor = supervisorFor(store, host);

    await supervisor.reconcile("github:123");
    await supervisor.reconcile("github:124");

    assert.equal(workingDirectories.get("github:123"), "/workspace/project/.northstar/runtime/stage-roots/stage-github-123-implementation-1");
    assert.equal(workingDirectories.get("github:124"), "/workspace/project/.northstar/runtime/stage-roots/stage-github-124-implementation-1");
    assert.notEqual(workingDirectories.get("github:123"), workingDirectories.get("github:124"));
    assert.notEqual(workingDirectories.get("github:123"), "/workspace/project");
  });
});

test("reconcile commits root planning before the host effect and persists trusted revision ids afterward", async () => {
  await withStore(async (store) => {
    store.createIssue(issueSnapshot());
    let createInput: Parameters<NonNullable<ManagedAgentHostAdapter["prepareRoot"]>>[0] | undefined;
    const host = hostAdapter({
      prepareRoot: async (input) => {
        createInput = input;
        assert.deepEqual(store.listHistory("github:123").map((entry) => entry.event_type), ["managed_command_planned"]);
        return rootHandle;
      },
      activateRoot: async (input) => {
        assert.equal(store.getIssue("github:123").runtime_context_json.owner_lease?.root_session_id, rootHandle.sessionId);
        assert.equal(store.listHistory("github:123").at(-1)?.event_type, "managed_stage_root_created");
        return input.root;
      },
    });
    const supervisor = supervisorFor(store, host);

    const result = await supervisor.reconcile("github:123");

    assert.match(createInput?.prompt ?? "", /bounded root prompt/);
    assert.match(createInput?.prompt ?? "", /Authorized profile capabilities/);
    assert.match(createInput?.prompt ?? "", /"name":"tester","tools":\["read","test"\],"workspace_mode":"read_only"/);
    assert.match(createInput?.prompt ?? "", /"release_mutations_allowed":false/);
    assert.match(createInput?.prompt ?? "", /must not merge it, close the issue/);
    assert.match(createInput?.prompt ?? "", /verify-then-release/);
    assert.match(createInput?.prompt ?? "", /task_results_reviewed must contain exact persisted task_id/);
    assert.match(createInput?.prompt ?? "", /accepted child results/);
    assert.match(createInput?.prompt ?? "", /current stage's task graph/);
    assert.deepEqual(createInput?.loadSkills, []);
    assert.equal(createInput?.stageSessionId, "stage:github:123:implementation:1");
    assert.equal(createInput?.workingDirectory, "/workspace/project/.northstar/runtime/stage-roots/stage-github-123-implementation-1");
    assert.equal(result.lifecycle_state, "running");
    assert.equal(result.runtime_context_json.owner_lease?.root_session_id, "pi-root");
    assert.equal(result.runtime_context_json.owner_lease?.role, "implementation_root");
    assert.equal(result.runtime_context_json.stage_sessions?.implementation.workflow_digest, workflowDigest);
    assert.equal(result.runtime_context_json.stage_sessions?.implementation.root_role_digest, rootRoleDigest);
    assert.deepEqual(store.listHistory("github:123").map((entry) => entry.event_type), [
      "managed_command_planned",
      "owner_lease_acquired",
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
    assert.equal(
      result.runtime_context_json.managed_tasks?.diagnose.workspace_path,
      "/workspace/project/.northstar/runtime/stage-roots/stage-github-123-implementation-1",
    );
    assert.equal(result.runtime_context_json.stage_sessions?.implementation.decision_round, 1);
  });
});

test("invalid terminating observations persist a stable rejection and retry without advancing", async () => {
  await withStore(async (store) => {
    store.createIssue(issueSnapshot());
    let correctionPrompt = "";
    const host = hostAdapter({
      runRootTurn: async () => ({
        sessionId: "wrong-root",
        decision: delegateDecision(301),
        startedAt: now,
        endedAt: now,
        telemetry: {},
      }),
      resumeSession: async (input) => {
        correctionPrompt = input.prompt;
        return { sessionId: rootHandle.sessionId, decision: delegateDecision(300), startedAt: now, endedAt: now, telemetry: {} };
      },
    });
    const supervisor = supervisorFor(store, host);
    await supervisor.reconcile("github:123");

    const result = await supervisor.reconcile("github:123");

    assert.equal(result.runtime_context_json.stage_cursor, "implementation");
    assert.equal(result.runtime_context_json.stage_sessions?.implementation.decision_round, 0);
    assert.equal(supervisorState(result).rootDecisionRetries["stage:github:123:implementation:1"], 1);
    const rejection = store.listHistory("github:123").find((entry) => entry.event_type === "root_decision_rejected");
    assert.equal(rejection?.payload.reason_code, "managed_root_decision_identity_invalid");
    assert.deepEqual(rejection?.payload.reason_codes, ["managed_root_decision_identity_invalid"]);
    assert.equal(store.listHistory("github:123").at(-1)?.event_type, "root_decision_rejected");

    await supervisor.reconcile("github:123");
    assert.match(correctionPrompt, /managed_root_decision_identity_invalid/);
    assert.match(correctionPrompt, /root_decision schema/);
  });
});

test("managed policy rejection preserves actionable correction codes", async () => {
  await withStore(async (store) => {
    store.createIssue(issueSnapshot());
    let correctionPrompt = "";
    const host = hostAdapter({
      runRootTurn: async () => ({
        sessionId: rootHandle.sessionId,
        decision: depthInvalidDelegateDecision(),
        startedAt: now,
        endedAt: now,
        telemetry: {},
      }),
      resumeSession: async (input) => {
        correctionPrompt = input.prompt;
        return { sessionId: rootHandle.sessionId, decision: delegateDecision(300), startedAt: now, endedAt: now, telemetry: {} };
      },
    });
    const supervisor = supervisorFor(store, host);
    await supervisor.reconcile("github:123");

    const rejected = await supervisor.reconcile("github:123");

    assert.equal(supervisorState(rejected).rootDecisionRejections["stage:github:123:implementation:1"]?.[0], "MANAGED_TASK_MAX_DEPTH");
    await supervisor.reconcile("github:123");
    assert.match(correctionPrompt, /MANAGED_TASK_MAX_DEPTH/);
    assert.match(correctionPrompt, /maxDepth=1/);
  });
});

test("rejected task results resume the same child with persisted reasons and schema", async () => {
  await withStore(async (store) => {
    store.createIssue(issueSnapshot());
    let correctionPrompt = "";
    let resumedSessionId = "";
    const host = hostAdapter({
      runChildTurn: async () => ({
        sessionId: "pi-child",
        runId: "wrong-run",
        result: taskResult("wrong-run"),
        startedAt: now,
        endedAt: now,
        telemetry: {},
      }),
      resumeSession: async (input) => {
        correctionPrompt = input.prompt;
        resumedSessionId = input.session.sessionId;
        return {
          sessionId: "pi-child",
          runId: "run:diagnose:1",
          result: taskResult("run:diagnose:1"),
          startedAt: now,
          endedAt: now,
          telemetry: {},
        };
      },
    });
    const supervisor = supervisorFor(store, host);

    await supervisor.reconcile("github:123");
    await supervisor.reconcile("github:123");
    await supervisor.reconcile("github:123");
    await supervisor.reconcile("github:123");
    const corrected = await supervisor.reconcile("github:123");

    assert.equal(resumedSessionId, "pi-child");
    assert.match(correctionPrompt, /managed_task_result_identity_invalid/);
    assert.match(correctionPrompt, /task_result schema/);
    assert.equal(corrected.runtime_context_json.managed_tasks?.diagnose.status, "accepted");
  });
});

test("root correction resumes the original responsible child with bounded verification feedback", async () => {
  await withStore(async (store) => {
    store.createIssue(issueSnapshot());
    let rootTurns = 0;
    let childResumeSession = "";
    let childResumePrompt = "";
    const host = hostAdapter({
      runRootTurn: async () => {
        rootTurns += 1;
        const decision = rootTurns === 1
          ? delegateDecision(300)
          : rootTurns === 2
            ? correctionDecision()
            : passDecisionForArtifact("managed-task-result:run:diagnose:1:2");
        return { sessionId: rootHandle.sessionId, decision, startedAt: now, endedAt: now, telemetry: {} };
      },
      runChildTurn: async (input) => ({
        sessionId: input.child.sessionId,
        runId: input.child.runId,
        result: taskResultFor(input.child.taskId, input.child.runId),
        startedAt: now,
        endedAt: now,
        telemetry: {},
      }),
      resumeSession: async (input) => {
        childResumeSession = input.session.sessionId;
        childResumePrompt = input.prompt;
        return {
          sessionId: input.session.sessionId,
          runId: "run:diagnose:1",
          result: taskResultFor("diagnose", "run:diagnose:1"),
          startedAt: now,
          endedAt: now,
          telemetry: {},
        };
      },
    });
    const supervisor = supervisorFor(store, host);

    await supervisor.reconcile("github:123");
    await supervisor.reconcile("github:123");
    await supervisor.reconcile("github:123");
    await supervisor.reconcile("github:123");
    const corrected = await supervisor.reconcile("github:123");
    assert.equal(corrected.runtime_context_json.managed_pending_corrections?.["run:diagnose:1"]?.mode, "resume");

    const resumed = await supervisor.reconcile("github:123");

    assert.equal(childResumeSession, "pi-child");
    assert.match(childResumePrompt, /Verification feedback/);
    assert.match(childResumePrompt, /Fix the failing integration path/);
    assert.equal(resumed.runtime_context_json.managed_tasks?.diagnose.status, "accepted");
    assert.equal(resumed.runtime_context_json.agent_runs?.["run:diagnose:1"].attempt, 2);
    assert.equal(resumed.runtime_context_json.managed_pending_corrections?.["run:diagnose:1"], undefined);
  });
});

test("correction compacts the original child session before retrying resume", async () => {
  await withStore(async (store) => {
    store.createIssue(issueSnapshot());
    let rootTurns = 0;
    let resumeAttempts = 0;
    let compactSummary = "";
    const host = hostAdapter({
      runRootTurn: async () => {
        rootTurns += 1;
        const decision = rootTurns === 1 ? delegateDecision(300) : rootTurns === 2 ? correctionDecision() : passDecisionForArtifact("managed-task-result:run:diagnose:1:2");
        return { sessionId: rootHandle.sessionId, decision, startedAt: now, endedAt: now, telemetry: {} };
      },
      runChildTurn: async (input) => ({
        sessionId: input.child.sessionId,
        runId: input.child.runId,
        result: taskResultFor("diagnose", input.child.runId),
        startedAt: now,
        endedAt: now,
        telemetry: {},
      }),
      resumeSession: async (input) => {
        resumeAttempts += 1;
        if (resumeAttempts === 1) throw new Error("PI_MANAGED_CONTEXT_COMPACTION_REQUIRED");
        return {
          sessionId: input.session.sessionId,
          runId: "run:diagnose:1",
          result: taskResultFor("diagnose", "run:diagnose:1"),
          startedAt: now,
          endedAt: now,
          telemetry: {},
        };
      },
      compactSession: async (input) => {
        compactSummary = input.summary;
        return input.session;
      },
    });
    const supervisor = supervisorFor(store, host);

    for (let index = 0; index < 5; index += 1) await supervisor.reconcile("github:123");
    const result = await supervisor.reconcile("github:123");

    assert.equal(resumeAttempts, 2);
    assert.match(compactSummary, /expected_artifact_kind/);
    assert.equal(result.runtime_context_json.managed_tasks?.diagnose.status, "accepted");
    assert.equal(result.runtime_context_json.agent_runs?.["run:diagnose:1"].attempt, 2);
  });
});

test("replacement correction preserves the old child run and starts a new child identity", async () => {
  await withStore(async (store) => {
    store.createIssue(issueSnapshot());
    let rootTurns = 0;
    let replacementRunId = "";
    const host = hostAdapter({
      runRootTurn: async () => {
        rootTurns += 1;
        const decision = rootTurns === 1
          ? delegateDecision(300)
          : rootTurns === 2
            ? correctionDecisionWithMode("replace")
            : passDecisionForArtifact("managed-task-result:run:diagnose:2:2");
        return { sessionId: rootHandle.sessionId, decision, startedAt: now, endedAt: now, telemetry: {} };
      },
      forkChildren: async (input) => {
        replacementRunId = input.replacementRunIds?.diagnose ?? "run:diagnose:1";
        return [{
          ...rootHandle,
          sessionId: replacementRunId === "run:diagnose:1" ? "pi-child" : "pi-child-replacement",
          sessionFile: `/sessions/${replacementRunId}.jsonl`,
          runId: replacementRunId,
          taskId: "diagnose",
          parentSessionId: rootHandle.sessionId,
        }];
      },
      runChildTurn: async (input) => ({
        sessionId: input.child.sessionId,
        runId: input.child.runId,
        result: taskResultFor("diagnose", input.child.runId),
        startedAt: now,
        endedAt: now,
        telemetry: {},
      }),
    });
    const supervisor = supervisorFor(store, host);

    for (let index = 0; index < 5; index += 1) await supervisor.reconcile("github:123");
    const corrected = store.getIssue("github:123");
    assert.equal(corrected.runtime_context_json.agent_runs?.["run:diagnose:1"].status, "lost");
    assert.equal(corrected.runtime_context_json.managed_tasks?.diagnose.status, "ready");
    const replaced = await supervisor.reconcile("github:123");
    assert.equal(replacementRunId, "run:diagnose:2");
    assert.equal(replaced.runtime_context_json.agent_runs?.["run:diagnose:1"].result_artifact_id, "managed-task-result:run:diagnose:1:1");
    assert.equal(replaced.runtime_context_json.agent_runs?.["run:diagnose:2"].attempt, 2);
    assert.equal(replaced.runtime_context_json.agent_runs?.["run:diagnose:2"].status, "queued");

    const accepted = await supervisor.reconcile("github:123");
    assert.equal(accepted.runtime_context_json.managed_tasks?.diagnose.status, "accepted");
    assert.equal(accepted.runtime_context_json.managed_pending_corrections?.["run:diagnose:1"], undefined);
  });
});

test("corrected implementation pass resumes the original verification root with prior evidence", async () => {
  await withStore(async (store) => {
    const verificationWorkflow: WorkflowDefinition = {
      ...workflow,
      roles: {
        ...workflow.roles,
        verification_root: {
          ...workflow.roles.implementation_root,
          agent: "pi",
          delegation: {
            ...workflow.roles.implementation_root.delegation!,
            required_outcomes: ["verification"],
          },
        },
      },
      stages: {
        implementation: { lifecycle_state: "running", role: "implementation_root", on_pass: "verification" },
        verification: { lifecycle_state: "verifying", role: "verification_root", on_pass: "done" },
        done: { lifecycle_state: "verified", role: "verification_root" },
      },
    };
    const snapshot = issueSnapshot();
    snapshot.runtime_context_json.stage_sessions = {
      implementation: {
        stage_session_id: "stage:github:123:implementation:1",
        stage: "implementation",
        role_name: "implementation_root",
        root_session_id: "pi-impl-root",
        root_session_file: "/sessions/pi-impl-root.jsonl",
        workflow_id: "software-development",
        workflow_version: "3.0",
        workflow_digest: workflowDigest,
        root_role_digest: rootRoleDigest,
        status: "assessing",
        generation: 1,
        decision_id: "decision-correction",
        decision_round: 2,
        correction_round: 1,
        task_ids: ["diagnose"],
      },
      verification: {
        stage_session_id: "stage:github:123:verification:1",
        stage: "verification",
        role_name: "verification_root",
        root_session_id: "pi-verify-root",
        root_session_file: "/sessions/pi-verify-root.jsonl",
        workflow_id: "software-development",
        workflow_version: "3.0",
        workflow_digest: workflowDigest,
        root_role_digest: rootRoleDigest,
        status: "suspended",
        generation: 1,
        decision_round: 1,
        correction_round: 0,
        verification_round: 1,
        task_ids: [],
        resume_requested: false,
        root_session_status: "unknown",
      },
    };
    snapshot.current_session_id = "pi-impl-root";
    snapshot.runtime_context_json.owner_lease = {
      lease_id: "impl-lease",
      root_session_id: "pi-impl-root",
      role: "implementation_root",
      generation: 1,
      heartbeat_seq: 0,
      last_heartbeat_at: now,
      expires_at: "2026-07-12T10:10:00.000Z",
    };
    snapshot.runtime_context_json.managed_correction_feedback = {
      failure_owner: "implementation",
      feedback: ["Fix the failing integration path."],
      evidence_refs: ["verify:test:42"],
      verification_stage_session_id: "stage:github:123:verification:1",
      verification_round: 1,
    };
    snapshot.runtime_context_json.managed_tasks = {
      diagnose: { ...planningTask("diagnose", [], "accepted", "scout"), accepted_result_artifact_id: "managed-task-result:run:diagnose:1:2" },
    };
    snapshot.runtime_context_json.agent_runs = {
      "run:diagnose:1": {
        run_id: "run:diagnose:1",
        idempotency_key: "managed-run:run:diagnose:1",
        stage_session_id: "stage:github:123:implementation:1",
        task_id: "diagnose",
        profile: "scout",
        workflow_digest: workflowDigest,
        profile_digest: profileDigest,
        parent_run_id: "pi-impl-root",
        session_id: "pi-child",
        session_file: "/sessions/pi-child.jsonl",
        status: "succeeded",
        attempt: 2,
        correction_round: 1,
        result_artifact_id: "managed-task-result:run:diagnose:1:2",
        started_at: now,
        ended_at: now,
      },
    };
    store.createIssue(snapshot);
    let resumedVerificationRoot = "";
    let resumedVerificationPrompt = "";
    const host = hostAdapter({
      runRootTurn: async () => ({
        sessionId: "pi-impl-root",
        decision: passDecisionForArtifact("managed-task-result:run:diagnose:1:2"),
        startedAt: now,
        endedAt: now,
        telemetry: {},
      }),
      inspectTree: async () => ({ root: { ...rootHandle, sessionId: "pi-verify-root", sessionFile: "/sessions/pi-verify-root.jsonl", sessionStatus: "resumable" }, children: [], observedAt: now }),
      resumeSession: async (input) => {
        resumedVerificationRoot = input.session.sessionId;
        resumedVerificationPrompt = input.prompt;
        return {
          sessionId: "pi-verify-root",
          decision: verificationDelegateDecision(),
          startedAt: now,
          endedAt: now,
          telemetry: {},
        };
      },
    });
    const supervisor = new ManagedStageSupervisor({
      ...supervisorInput(store, host),
      workflow: verificationWorkflow,
      rootRoleDigests: { implementation_root: rootRoleDigest, verification_root: rootRoleDigest },
    });

    const implementationPassed = await supervisor.reconcile("github:123");
    assert.equal(implementationPassed.runtime_context_json.stage_cursor, "verification", JSON.stringify(store.listHistory("github:123").slice(-8)));
    assert.equal(implementationPassed.runtime_context_json.stage_sessions?.verification.resume_requested, true);

    await supervisor.reconcile("github:123");
    const verificationStarted = await supervisor.reconcile("github:123");

    assert.equal(resumedVerificationRoot, "pi-verify-root");
    assert.match(resumedVerificationPrompt, /Fix the failing integration path/);
    assert.match(resumedVerificationPrompt, /verify:test:42/);
    assert.equal(verificationStarted.runtime_context_json.stage_sessions?.verification.root_session_id, "pi-verify-root");
    assert.equal(verificationStarted.runtime_context_json.stage_sessions?.verification.status, "waiting_children");
  });
});

test("a child batch starts dependency-ready Pi turns concurrently", async () => {
  await withStore(async (store) => {
    store.createIssue(issueSnapshot());
    const started = new Set<string>();
    let releaseBatch!: () => void;
    let signalBoth!: () => void;
    const bothStarted = new Promise<void>((resolve) => { signalBoth = resolve; });
    const gate = new Promise<void>((resolve) => { releaseBatch = resolve; });
    const host = hostAdapter({
      runRootTurn: async () => ({
        sessionId: rootHandle.sessionId,
        decision: parallelDelegateDecision(),
        startedAt: now,
        endedAt: now,
        telemetry: {},
      }),
      forkChildren: async (input) => input.tasks.map((task) => ({
        ...rootHandle,
        sessionId: `pi-child-${task.task_id}`,
        sessionFile: `/sessions/pi-child-${task.task_id}.jsonl`,
        runId: `run:${task.task_id}:1`,
        taskId: task.task_id,
        parentSessionId: rootHandle.sessionId,
      })),
      runChildTurn: async (input) => {
        started.add(input.child.taskId);
        if (started.size === 2) signalBoth();
        await gate;
        return {
          sessionId: input.child.sessionId,
          runId: input.child.runId,
          result: taskResultFor(input.child.taskId, input.child.runId),
          startedAt: now,
          endedAt: now,
          telemetry: {},
        };
      },
    });
    const supervisor = supervisorFor(store, host);
    await supervisor.reconcile("github:123");
    await supervisor.reconcile("github:123");
    await supervisor.reconcile("github:123");

    const batch = supervisor.reconcile("github:123");
    await Promise.race([
      bothStarted,
      new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error("children did not start concurrently")), 500)),
    ]);
    releaseBatch();
    const result = await batch;

    assert.deepEqual([...started].sort(), ["diagnose", "inspect"]);
    assert.equal(result.runtime_context_json.managed_tasks?.diagnose.status, "accepted");
    assert.equal(result.runtime_context_json.managed_tasks?.inspect.status, "accepted");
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

test("cancel persists planned and cancelling state before aborting the host tree", async () => {
  await withStore(async (store) => {
    store.createIssue(issueSnapshot());
    let abortCalls = 0;
    const host = hostAdapter({
      abortTree: async () => {
        abortCalls += 1;
        assert.equal(store.getIssue("github:123").runtime_context_json.stage_sessions?.implementation.status, "cancelling");
        assert.deepEqual(store.listHistory("github:123").slice(-2).map((entry) => entry.event_type), [
          "managed_command_planned",
          "managed_stage_cancel_requested",
        ]);
        return { root: { ...rootHandle, executionStatus: "terminated" }, children: [], observedAt: now };
      },
    });
    const supervisor = supervisorFor(store, host);
    await supervisor.reconcile("github:123");

    const result = await supervisor.cancel("github:123", "operator_cancel");

    assert.equal(result.runtime_context_json.stage_sessions?.implementation.status, "blocked");
    assert.equal(store.listHistory("github:123").at(-1)?.event_type, "stage_tree_cancelled");
    await supervisor.cancel("github:123", "operator_cancel");
    assert.equal(abortCalls, 1);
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

    assert.equal(store.getIssue("github:123").runtime_context_json.stage_sessions?.implementation.status, "cancelling");
    assert.equal(store.listHistory("github:123").at(-1)?.event_type, "managed_stage_cancel_requested");
    assert.deepEqual(nextManagedStageCommand({
      snapshot: store.getIssue("github:123"),
      stage: "implementation",
      role: rolePolicy,
      availableChildSlots: 4,
    }), { type: "none" });
  });
});

test("cancel persists terminal child observations before completing the stage tree cancellation", async () => {
  await withStore(async (store) => {
    store.createIssue(issueSnapshot());
    const child: ManagedHostChildHandle = {
      ...rootHandle,
      sessionId: "pi-child",
      sessionFile: "/sessions/pi-child.jsonl",
      executionStatus: "terminated",
      runId: "run:diagnose:1",
      taskId: "diagnose",
      parentSessionId: rootHandle.sessionId,
    };
    const host = hostAdapter({
      abortTree: async () => ({
        root: { ...rootHandle, executionStatus: "terminated" },
        children: [child],
        observedAt: now,
      }),
    });
    const supervisor = supervisorFor(store, host);
    await supervisor.reconcile("github:123");
    await supervisor.reconcile("github:123");
    await supervisor.reconcile("github:123");

    const cancelled = await supervisor.cancel("github:123", "operator_cancel");

    assert.equal(cancelled.runtime_context_json.managed_tasks?.diagnose.status, "cancelled");
    assert.equal(cancelled.runtime_context_json.agent_runs?.[child.runId].status, "cancelled");
    assert.equal(store.listHistory("github:123").at(-1)?.event_type, "stage_tree_cancelled");
  });
});

test("child observations are accepted in the Store and a valid root pass advances the workflow", async () => {
  await withStore(async (store) => {
    store.createIssue(issueSnapshot());
    let rootTurns = 0;
    const rootPrompts: string[] = [];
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
      runRootTurn: async (input) => {
        rootPrompts.push(input.prompt);
        return {
          sessionId: rootHandle.sessionId,
          decision: rootTurns++ === 0 ? delegateDecision(300) : passDecision(),
          startedAt: now,
          endedAt: now,
          telemetry: {},
        };
      },
      forkChildren: async () => {
        assert.deepEqual(store.listHistory("github:123").slice(-2).map((entry) => entry.event_type), [
          "managed_command_planned",
          "managed_task_ready",
        ]);
        return [child];
      },
      runChildTurn: async (input) => {
        childPrompt = input.prompt;
        assert.equal(store.listHistory("github:123").at(-1)?.event_type, "managed_child_observed");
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

    assert.equal(childPrompt, "bounded child prompt:diagnose");
    assert.equal(
      childResult.runtime_context_json.managed_tasks?.diagnose.status,
      "accepted",
      JSON.stringify(store.listHistory("github:123").slice(-6)),
    );
    assert.equal(childResult.runtime_context_json.agent_runs?.[child.runId].telemetry?.duration_ms, 25);
    const completed = await supervisor.reconcile("github:123");
    assert.match(rootPrompts.at(-1) ?? "", /managed-task-result:run:diagnose:1:1/);
    assert.match(rootPrompts.at(-1) ?? "", /Diagnosis complete/);
    assert.equal(completed.runtime_context_json.stage_sessions?.implementation.status, "completed");
    assert.equal(completed.runtime_context_json.stage_cursor, "done");
    assert.equal(completed.lifecycle_state, "verified");
    assert.deepEqual(
      (completed.runtime_context_json.managed_stage_artifacts as Record<string, unknown>).implementation,
      passDecision().kind === "pass" ? passDecision().stage_artifact : undefined,
    );
    assert.equal(
      ((completed.runtime_context_json.managed_stage_assessments as Record<string, { recommendation: string }>).implementation).recommendation,
      "advance",
    );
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

function depthInvalidDelegateDecision(): RootDecision {
  const first = delegateDecision(300);
  if (first.kind !== "delegate") throw new Error("delegate decision expected");
  return {
    ...first,
    tasks: [
      ...first.tasks,
      {
        ...first.tasks[0],
        task_id: "implement",
        title: "Implement",
        objective: "Implement the change",
        profile: "implementer",
        required: true,
        depends_on: ["diagnose"],
      },
      {
        ...first.tasks[0],
        task_id: "test",
        title: "Test",
        objective: "Verify the change",
        profile: "tester",
        required: false,
        depends_on: ["implement"],
      },
    ],
  };
}

function parallelDelegateDecision(): RootDecision {
  const first = delegateDecision(300);
  if (first.kind !== "delegate") throw new Error("delegate decision expected");
  return {
    ...first,
    tasks: [
      ...first.tasks,
      {
        ...first.tasks[0],
        task_id: "inspect",
        title: "Inspect",
        objective: "Inspect the tests independently",
      },
    ],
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

function correctionDecision(): RootDecision {
  return correctionDecisionWithMode("resume");
}

function correctionDecisionWithMode(mode: "resume" | "replace"): RootDecision {
  return {
    schema_version: "1.0",
    artifact_kind: "root_decision",
    issue_number: 123,
    stage: "implementation",
    stage_session_id: "stage:github:123:implementation:1",
    observed_at: now,
    decision_id: "decision-correction",
    decision_round: 2,
    kind: "correct",
    assessment_id: "verification-failure-1",
    actions: [{
      task_id: "diagnose",
      target_run_id: "run:diagnose:1",
      mode,
      reason: "verification_feedback",
      required_corrections: ["Fix the failing integration path."],
      evidence_refs: ["verify:test:42"],
    }],
  };
}

function verificationDelegateDecision(): RootDecision {
  return {
    schema_version: "1.0",
    artifact_kind: "root_decision",
    issue_number: 123,
    stage: "verification",
    stage_session_id: "stage:github:123:verification:1",
    observed_at: now,
    decision_id: "verification-decision-2",
    decision_round: 2,
    kind: "delegate",
    tasks: [{
      task_id: "verify-tests",
      title: "Run verification tests",
      objective: "Run the real verification commands",
      profile: "tester",
      required: true,
      depends_on: [],
      read_scope: ["src", "tests"],
      write_scope: [],
      timeout_seconds: 300,
      expected_result: "task_result",
    }],
  };
}

function passDecisionForArtifact(artifactId: string): RootDecision {
  const decision = passDecision();
  if (decision.kind !== "pass") throw new Error("pass decision expected");
  return {
    ...decision,
    decision_id: "decision-pass-after-correction",
    decision_round: 3,
    assessment: {
      ...decision.assessment,
      assessment_id: "assessment-after-correction",
      requirements: [{ id: "implementation", status: "pass", evidence_refs: [artifactId] }],
      task_results_reviewed: ["diagnose"],
    },
    stage_artifact: {
      ...decision.stage_artifact,
      evidence_refs: [artifactId],
    },
  };
}

function taskResult(runId: string) {
  return taskResultFor("diagnose", runId);
}

function taskResultFor(taskId: string, runId: string) {
  return {
    schema_version: "1.0" as const,
    artifact_kind: "task_result" as const,
    issue_number: 123,
    stage: "implementation",
    stage_session_id: "stage:github:123:implementation:1",
    observed_at: now,
    task_id: taskId,
    run_id: runId,
    profile: "scout",
    status: "succeeded" as const,
    summary: `${taskId} complete`,
    evidence_refs: [`managed-task-result:${runId}:1`],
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
    prepareRoot: async () => rootHandle,
    activateRoot: async (input) => input.root,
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
    leaseTimeoutSeconds: 600,
    maxActiveRoots: 2,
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
