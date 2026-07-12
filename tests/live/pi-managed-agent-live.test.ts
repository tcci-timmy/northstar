import assert from "node:assert/strict";
import { execFile as execFileCallback } from "node:child_process";
import test from "node:test";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { PiManagedAgentAdapter } from "../../src/adapters/host/pi-managed-agent.ts";
import type {
  CreateManagedRootInput,
  ForkManagedChildrenInput,
  ManagedHostChildHandle,
  ManagedHostSessionHandle,
  ManagedRootDecisionObservation,
  ManagedTaskResultObservation,
  ResumeManagedSessionInput,
  RunManagedChildTurnInput,
  RunManagedRootTurnInput,
} from "../../src/adapters/host/managed-agent.ts";

const enabled = process.env.NORTHSTAR_PI_MANAGED_LIVE === "1";
const execFile = promisify(execFileCallback);
const profileDigest = "c".repeat(64);

test("real Pi root forks parallel persisted children and resumes the same root", { skip: !enabled }, async () => {
  const cwd = await mkdtemp(join(tmpdir(), "northstar-pi-managed-live-"));
  await execFile("git", ["init", "--initial-branch=main"], { cwd });
  await writeFile(join(cwd, "package.json"), '{"name":"pi-live-contract","private":true}\n', "utf8");
  await writeFile(join(cwd, "README.md"), "# Pi managed live contract\n\nThe repository contains one package.\n", "utf8");
  await execFile("git", ["add", "package.json", "README.md"], { cwd });
  await execFile("git", [
    "-c", "user.name=Northstar Live",
    "-c", "user.email=northstar-live@example.invalid",
    "commit", "-m", "chore: initialize live contract repo",
  ], { cwd });

  const adapter = new PiManagedAgentAdapter({ workingDirectory: cwd });
  const root = await adapter.createRoot(realRootInput(cwd));
  const decision = await adapter.runRootTurn(realDelegateTurn(root));
  assert.equal(decision.decision.kind, "delegate");
  const children = await adapter.forkChildren(realChildForkInput(root, decision, cwd));
  assert.equal(children.length, 2);
  assert.notEqual(children[0].sessionId, children[1].sessionId);
  assert.notEqual(children[0].sessionFile, children[1].sessionFile);

  const results = await Promise.all(children.map((child) => adapter.runChildTurn(realChildTurn(child))));
  assert.equal(results.every((result) => result.result.status === "succeeded"), true);
  assert.deepEqual(results.map((result) => result.result.task_id), [...results]
    .map((result) => result.result.task_id)
    .sort((left, right) => left.localeCompare(right)));
  assert.equal(intervalsOverlap(results[0], results[1]), true);

  const resumed = await adapter.resumeSession(realAssessmentTurn(root, results));
  assert.equal(resumed.sessionId, root.sessionId);
  assert.match(await readFile(root.sessionFile, "utf8"), /northstar_stage_decision/);
  await Promise.all(children.map((child) => readFile(child.sessionFile, "utf8")));
});

function realRootInput(cwd: string): CreateManagedRootInput {
  return {
    issueId: "github:900001",
    issueNumber: 900001,
    stage: "implementation",
    stageSessionId: "stage:github:900001:implementation:1",
    roleName: "implementation_root",
    model: liveModel(),
    tools: ["read", "grep"],
    loadSkills: [],
    workingDirectory: cwd,
    prompt: "Inspect this git repository and delegate exactly two independent read-only tasks using only profile scout: package-inspection scoped to package.json and readme-inspection scoped to README.md. Each task is required, has no dependencies or writes, uses timeout_seconds 120, and expects task_result. Submit northstar_stage_decision with kind delegate.",
    idempotencyKey: "managed-root:github:900001:implementation:1",
  };
}

function realDelegateTurn(root: ManagedHostSessionHandle): RunManagedRootTurnInput {
  return {
    root,
    prompt: "Return exactly the two requested required scout tasks with no dependencies and non-overlapping read scopes.",
    expectedDecisionRound: 1,
    idempotencyKey: "managed-root-turn:github:900001:implementation:1:1",
  };
}

function realChildForkInput(
  root: ManagedHostSessionHandle,
  observation: ManagedRootDecisionObservation,
  cwd: string,
): ForkManagedChildrenInput {
  if (observation.decision.kind !== "delegate") throw new Error("Expected a delegate decision");
  return {
    root,
    tasks: observation.decision.tasks.map((task) => ({
      ...task,
      stage_session_id: "stage:github:900001:implementation:1",
      stage: "implementation",
      profile_digest: profileDigest,
      workspace_mode: "read_only",
      workspace_path: cwd,
      max_attempts: 1,
      max_correction_rounds: 1,
      status: "ready",
    })),
    profiles: {
      scout: {
        model: liveModel(),
        tools: ["read", "grep"],
        workspace_mode: "read_only",
      },
    },
    maxParallel: 2,
    idempotencyKey: "managed-fork:github:900001:implementation:1:1",
  };
}

function realChildTurn(child: ManagedHostChildHandle): RunManagedChildTurnInput {
  return {
    child,
    prompt: "Inspect only the assigned scope, make no edits, and submit northstar_task_result with status succeeded and concrete evidence.",
    idempotencyKey: `managed-child-turn:${child.runId}:1`,
  };
}

function realAssessmentTurn(
  root: ManagedHostSessionHandle,
  results: ManagedTaskResultObservation[],
): ResumeManagedSessionInput {
  return {
    session: root,
    prompt: `Assess these normalized child results and submit a pass decision: ${JSON.stringify(results.map((result) => result.result))}`,
    expectedArtifactKind: "root_decision",
    idempotencyKey: "managed-root-assess:github:900001:implementation:1:2",
  };
}

function intervalsOverlap(left: ManagedTaskResultObservation, right: ManagedTaskResultObservation): boolean {
  return Date.parse(left.startedAt) < Date.parse(right.endedAt)
    && Date.parse(right.startedAt) < Date.parse(left.endedAt);
}

function liveModel(): string {
  const model = process.env.NORTHSTAR_PI_MANAGED_MODEL;
  if (!model) throw new Error("NORTHSTAR_PI_MANAGED_MODEL must name a doctor-qualified Pi model");
  return model;
}
