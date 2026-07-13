# Pi-First Managed Agent Engineering Loop Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a durable Pi-first engineering loop in which a stage root plans and supervises multiple background subagents, evaluates their structured results, resumes original sessions for corrections, and advances only after deterministic barriers and real independent verification.

**Architecture:** Add workflow-v3 managed-agent contracts, a pure task-DAG and barrier module, append-only managed-stage events, a deep `ManagedStageSupervisor`, and a production `PiManagedAgentAdapter` using persistent Pi sessions and terminating structured-output tools. Northstar remains the lifecycle authority; Pi executes root and child turns; root LLMs own decomposition and semantic assessment. Qualification uses the production CLI against real Pi sessions, real GitHub issues/PRs, real git worktrees, and the real SQLite control plane.

**Tech Stack:** TypeScript ESM, Node.js `>=22.22.2`, `node:test`, SQLite through the existing `SqliteControlPlaneStore`, `@earendil-works/pi-coding-agent`, `typebox@^1.1.38`, GitHub REST/GraphQL adapters, git argv execution, YAML workflow packages.

## Global Constraints

- Design source: `docs/superpowers/specs/2026-07-11-pi-first-managed-agent-loop-design.md`.
- Pi is the only workflow-v3 production host in this plan; Codex and OpenCode remain on workflow v2.
- Do not add lifecycle states or runtime database tables.
- Effects execute only after history and snapshot commit.
- Root LLMs recommend decisions; only Northstar commits lifecycle transitions.
- `implementation`, `verification`, and `release` use independent durable root sessions.
- Verification failure owned by implementation resumes the original implementation root by default.
- Same-owner correction resumes the original child session by default.
- Reverification resumes the original verification root by default.
- Workflow YAML defines allowlisted profiles and limits; roots define runtime task instances.
- Default `max_depth` is `1`; recursive child delegation is rejected.
- Git remains agent-owned; Northstar validates declarations and evidence but does not commit, push, create PRs, or merge.
- New managed-agent acceptance evidence must not come from fake, mock, smoke, fixture, or seeded-intake paths.
- Required E2E gates use real Pi credentials/model calls, real GitHub issues/branches/PRs/merges, real git worktrees, persisted Pi session files, and the real SQLite database.
- Live E2E GitHub mutations require an explicit operator confirmation gate immediately before execution.
- Live qualification repository is `tcci-timmy/northstar-todo`; source code must read it from `NORTHSTAR_LIVE_GITHUB_REPO`, not hard-code it.
- Do not persist raw prompts, transcripts, full logs, terminal dumps, browser traces, or secrets.
- Keep external commands as argv arrays; never introduce shell-chain execution.
- Preserve unrelated worktree changes, including the existing `package-lock.json`, `.northstar/`, and `AGENTS.md` state.
- Every task ends in a focused commit and must leave `npm test` green after Task 1 restores the baseline.

## File Map

### New production modules

- `src/types/managed-agent.ts`: workflow-v3 profiles, tasks, runs, root decisions, assessments, stage sessions, and host observations.
- `src/runtime/managed-stage-policy.ts`: pure task-DAG validation, ready-task selection, write-scope checks, and stage/result barriers.
- `src/runtime/managed-stage-events.ts`: pure snapshot mutations and compact history for managed-stage events.
- `src/adapters/host/managed-agent.ts`: deep host execution interface shared by the supervisor and Pi adapter.
- `src/adapters/host/pi-structured-output.ts`: terminating Pi tool schemas for root decisions and child task results.
- `src/adapters/host/pi-managed-agent.ts`: persistent root/child creation, parallel execution, resume, inspect, abort, and telemetry.
- `src/orchestrator/managed-stage-supervisor.ts`: stage command planning and orchestration across store, workflow policy, and managed host adapter.

### New focused tests

- `tests/workflow/managed-agent-workflow.test.ts`: direct workflow-v3 schema validation.
- `tests/runtime/managed-stage-policy.test.ts`: direct pure-policy tests with explicit values.
- `tests/runtime/managed-stage-events.test.ts`: direct state and real SQLite persistence tests.
- `tests/orchestrator/managed-stage-supervisor.test.ts`: deterministic command-planning tests without a host substitute.
- `tests/live/pi-managed-agent-live.test.ts`: real Pi SDK session create/fork/resume/abort contract.

### New real E2E suite

- `tests/e2e-full-live-pi-managed-agent/env.ts`: strict live environment and consent validation.
- `tests/e2e-full-live-pi-managed-agent/runtime-evidence.ts`: reads real SQLite/history/session evidence.
- `tests/e2e-full-live-pi-managed-agent/harness.ts`: drives production CLI, real git/GitHub operations, and process restart.
- `tests/e2e-full-live-pi-managed-agent/parallel-engineering-loop.test.ts`: real multi-child full lifecycle.
- `tests/e2e-full-live-pi-managed-agent/verification-correction-loop.test.ts`: real verification failure and original-session correction.
- `tests/e2e-full-live-pi-managed-agent/restart-recovery-loop.test.ts`: real daemon termination and recovery.
- `tests/e2e-full-live-pi-managed-agent/cancellation-loop.test.ts`: real operator cancellation cascading to active Pi descendants.
- `tests/e2e-full-live-pi-managed-agent/timeout-loop.test.ts`: real Pi child timeout, abort, and exception policy.
- `tests/e2e-full-live-pi-managed-agent/invalid-structured-output-loop.test.ts`: real Pi root output rejection and bounded quarantine.
- `tests/e2e-full-live-pi-managed-agent/metrics.ts`: quantitative acceptance metrics.
- `tests/e2e-full-live-pi-managed-agent/index.test.ts`: suite entrypoint.
- `tests/e2e-full-live-pi-managed-agent/run-gates.ts`: sequential live gate runner.

### Existing modules modified

- `skills/northstar/scripts/lib/spec-plan-intake.mjs`
- `tests/skills/northstar-spec-plan-intake.test.ts`
- `src/types/workflow.ts`
- `src/types/control-plane.ts`
- `src/types/host.ts`
- `src/types/workflow-validation.ts`
- `src/config/schema.ts`
- `src/runtime/artifacts.ts`
- `src/runtime/state-machine.ts`
- `src/runtime/repair.ts`
- `src/adapters/host/capabilities.ts`
- `src/adapters/host/pi-worker.ts`
- `src/adapters/host/worker-factory.ts`
- `src/orchestrator/production-dependencies.ts`
- `src/orchestrator/production-factory.ts`
- `src/orchestrator/cycle.ts`
- `src/orchestrator/software-dev-contract.ts`
- `src/orchestrator/software-dev-driver.ts`
- `src/orchestrator/inspect.ts`
- `src/operator-dashboard/models.ts`
- `src/operator-dashboard/read-model.ts`
- `src/config/load-config.ts`
- `skills/northstar/templates/workflow.issue-to-pr-release.yaml`
- `skills/northstar/scripts/lib/config-renderer.mjs`
- `skills/northstar/scripts/lib/doctor.mjs`
- `tests/index.test.ts`
- `package.json`
- `package-lock.json`

---

### Task 1: Restore a Green Baseline Without Weakening Token Detection

**Files:**
- Modify: `skills/northstar/scripts/lib/spec-plan-intake.mjs:26-31`
- Modify: `tests/skills/northstar-spec-plan-intake.test.ts:414-426`
- Verify: `tests/cli/cli.test.ts:236-410`

**Interfaces:**
- Consumes: existing `generateIssueDraftsFromSpecPlan(input)`.
- Produces: secret detection that rejects explicit GitHub/OpenAI token formats without classifying arbitrary long alphanumeric prose as a secret.

- [ ] **Step 1: Add a regression test for long non-secret plan content**

Add this test next to the existing secret-shaped-value test:

```ts
test("northstar spec plan intake accepts long non-secret prose", async () => {
  const { generateIssueDraftsFromSpecPlan } = await import(intakeModule);
  const result = generateIssueDraftsFromSpecPlan({
    specText,
    planText: `${planText}\n\nImplementation note: abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMN is a public correlation label, not a credential.`,
    specPath: "docs/specs/search.md",
    planPath: "docs/plans/search.md",
    repo: "owner/repo",
  });
  assert.equal(result.issueDrafts.length > 0, true);
});
```

- [ ] **Step 2: Run the focused test and verify the current detector fails**

Run: `node --disable-warning=ExperimentalWarning tests/skills/northstar-spec-plan-intake.test.ts`

Expected: FAIL with `NORTHSTAR_SPEC_PLAN_SECRET_LEAK_DETECTED` in the new long-prose case.

- [ ] **Step 3: Remove the unscoped base64-like pattern**

Change `secretPatterns` to explicit credential formats only:

```js
const secretPatterns = Object.freeze([
  /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  /\bsk-[A-Za-z0-9_-]{20,}\b/,
]);
```

Do not weaken the existing GitHub/OpenAI token assertions.

- [ ] **Step 4: Run the focused and CLI planning tests**

Run: `node --disable-warning=ExperimentalWarning tests/skills/northstar-spec-plan-intake.test.ts`

Expected: PASS, including both long-prose acceptance and explicit token rejection.

Run: `node --disable-warning=ExperimentalWarning tests/cli/cli.test.ts`

Expected: PASS with no `NORTHSTAR_SPEC_PLAN_SECRET_LEAK_DETECTED` failures.

- [ ] **Step 5: Re-establish the repository baseline**

Run: `npm test`

Expected: exit `0`, zero failed tests.

- [ ] **Step 6: Commit**

```bash
git add skills/northstar/scripts/lib/spec-plan-intake.mjs tests/skills/northstar-spec-plan-intake.test.ts
git commit -m "fix(planning): avoid non-secret plan false positives"
```

### Task 2: Add Workflow-v3 Managed-Agent Contracts

**Files:**
- Create: `src/types/managed-agent.ts`
- Create: `tests/workflow/managed-agent-workflow.test.ts`
- Modify: `src/types/workflow.ts:8-294`
- Modify: `src/types/workflow-validation.ts:1-40`
- Modify: `src/adapters/host/capabilities.ts:3-75`
- Modify: `tests/index.test.ts`

**Interfaces:**
- Consumes: `validateWorkflow(value, options)` and existing workflow role/stage types.
- Produces: `AgentProfileDefinition`, `DelegationPolicyDefinition`, `SessionPolicyDefinition`, `RootDecision`, `TaskResult`, `ManagedHostCapabilityName`, and workflow-v3 normalized fields.

- [ ] **Step 1: Write direct workflow-v3 validation tests**

Create `tests/workflow/managed-agent-workflow.test.ts` with explicit objects, not file-backed test data:

```ts
import assert from "node:assert/strict";
import test from "node:test";
import { validateWorkflow } from "../../src/types/workflow.ts";

const managedWorkflow = {
  id: "issue_to_pr_release",
  version: "3.0",
  domain: "software_development",
  required_host_capabilities: [
    "durable_session", "fork_child", "resume_session",
    "abort_run", "structured_decision", "parallel_children",
  ],
  agent_profiles: {
    scout: { model: "anthropic/claude-haiku", tools: ["read", "grep"], workspace_mode: "read_only" },
    implementer: { model: "anthropic/claude-sonnet", tools: ["read", "edit", "bash"], workspace_mode: "isolated_worktree" },
  },
  roles: {
    implementation_root: {
      run_mode: "managed_root",
      agent: "engineering_root",
      model: "anthropic/claude-sonnet",
      load_skills: [],
      decision_artifact: "root_decision",
      artifact: "implementation_result",
      timeout_seconds: 1800,
      delegation: {
        strategy: "root_planned",
        allowed_profiles: ["scout", "implementer"],
        max_tasks: 8,
        max_parallel: 4,
        max_depth: 1,
        max_correction_rounds: 3,
        required_outcomes: ["implementation_complete", "tests_passed", "root_assessment_passed"],
      },
      session_policy: { resume: "preferred", compact_before_replace: true },
    },
  },
  stages: {
    implementation: { lifecycle_state: "running", role: "implementation_root" },
  },
};

test("workflow v3 accepts a Pi-qualified managed root", () => {
  const workflow = validateWorkflow(managedWorkflow, {
    hostCapabilities: {
      run_modes: ["managed_root"],
      role_fields: ["agent", "model", "load_skills", "timeout_seconds", "decision_artifact", "delegation", "session_policy"],
      managed_capabilities: managedWorkflow.required_host_capabilities,
    },
  });
  assert.equal(workflow.roles.implementation_root.run_mode, "managed_root");
  assert.deepEqual(workflow.roles.implementation_root.delegation?.allowed_profiles, ["scout", "implementer"]);
});

test("workflow v3 rejects an unknown child profile", () => {
  const invalid = structuredClone(managedWorkflow);
  invalid.roles.implementation_root.delegation.allowed_profiles.push("unknown");
  assert.throws(() => validateWorkflow(invalid), /WORKFLOW_UNKNOWN_AGENT_PROFILE/);
});

test("workflow v3 rejects a host missing resume_session", () => {
  assert.throws(() => validateWorkflow(managedWorkflow, {
    hostCapabilities: {
      run_modes: ["managed_root"],
      role_fields: ["agent", "model", "load_skills", "timeout_seconds", "decision_artifact", "delegation", "session_policy"],
      managed_capabilities: ["durable_session", "fork_child", "abort_run", "structured_decision", "parallel_children"],
    },
  }), /WORKFLOW_UNSUPPORTED_HOST_CAPABILITY/);
});
```

Import the new test from `tests/index.test.ts`.

- [ ] **Step 2: Run the workflow test and verify it fails**

Run: `node --disable-warning=ExperimentalWarning tests/workflow/managed-agent-workflow.test.ts`

Expected: FAIL because `managed_root`, profiles, delegation, and managed capabilities are not defined.

- [ ] **Step 3: Define managed-agent contract types**

Create `src/types/managed-agent.ts` with these exact public types:

```ts
export const managedHostCapabilityNames = [
  "durable_session", "fork_child", "resume_session", "abort_run",
  "structured_decision", "parallel_children", "session_inspection", "context_compaction",
] as const;
export type ManagedHostCapabilityName = typeof managedHostCapabilityNames[number];

export type WorkspaceMode = "read_only" | "isolated_worktree" | "release_root";
export interface AgentProfileDefinition {
  model: string;
  tools: string[];
  workspace_mode: WorkspaceMode;
  load_skills?: string[];
}
export interface DelegationPolicyDefinition {
  strategy: "root_planned";
  allowed_profiles: string[];
  max_tasks: number;
  max_parallel: number;
  max_depth: number;
  max_correction_rounds: number;
  required_outcomes: string[];
}
export interface SessionPolicyDefinition {
  resume: "preferred";
  compact_before_replace: boolean;
}
```

Also define the discriminated `RootDecision` union (`delegate`, `correct`, `pass`, `blocked`) and `TaskResult` exactly as the design spec, with a shared identity envelope. Every delegated task includes `objective` and `timeout_seconds`; validation requires a positive integer no greater than the selected root role's `timeout_seconds` and the runtime child timeout.

Define the persisted runtime records in the same module so downstream tasks do not invent local variants:

```ts
export type ManagedTaskStatus =
  | "planned" | "ready" | "queued" | "running" | "result_received"
  | "accepted" | "rejected" | "blocked" | "failed" | "cancelled" | "lost";
export type ManagedAgentRunStatus =
  | "queued" | "running" | "cancelling" | "succeeded"
  | "blocked" | "failed" | "cancelled" | "lost";
export type ManagedStageSessionStatus =
  | "planned" | "running_root_turn" | "waiting_children" | "assessing"
  | "suspended" | "completed" | "blocked" | "failed" | "lost";

export interface ManagedRunTelemetry {
  duration_ms?: number;
  error_count?: number;
  token_usage?: { input?: number; output?: number; cache_read?: number; cache_write?: number; total?: number };
  cost?: { estimated_usd?: number; known?: boolean };
}
export interface ManagedCapabilitySnapshot {
  host: "pi";
  capabilities: ManagedHostCapabilityName[];
  observed_at: string;
}

export interface ManagedTask {
  task_id: string;
  stage_session_id: string;
  stage: string;
  title: string;
  objective: string;
  profile: string;
  required: boolean;
  depends_on: string[];
  read_scope: string[];
  write_scope: string[];
  workspace_mode: WorkspaceMode;
  workspace_path?: string;
  expected_result: "task_result";
  max_attempts: number;
  max_correction_rounds: number;
  timeout_seconds: number;
  status: ManagedTaskStatus;
  accepted_result_artifact_id?: string;
}

export interface ManagedAgentRun {
  run_id: string;
  idempotency_key: string;
  stage_session_id: string;
  task_id: string;
  profile: string;
  parent_run_id: string;
  session_id: string;
  session_file: string;
  status: ManagedAgentRunStatus;
  attempt: number;
  correction_round: number;
  started_at?: string;
  last_observed_at?: string;
  ended_at?: string;
  result_artifact_id?: string;
  terminal_reason?: string;
  capability_report?: ManagedCapabilitySnapshot;
  telemetry?: ManagedRunTelemetry;
}

export interface ManagedStageSession {
  stage_session_id: string;
  stage: string;
  role_name: string;
  root_session_id: string;
  root_session_file: string;
  status: ManagedStageSessionStatus;
  generation: number;
  decision_round: number;
  correction_round: number;
  verification_round?: number;
  task_ids: string[];
  last_assessment_id?: string;
  resume_requested?: boolean;
  replaced_session_id?: string;
  replacement_reason?: string;
  root_session_status?: "resumable" | "missing" | "corrupt" | "unknown";
  barrier_blockers?: string[];
}
```

- [ ] **Step 4: Normalize workflow-v3 fields**

Extend `RoleDefinition` and `WorkflowDefinition`:

```ts
export interface RoleDefinition {
  run_mode: string;
  agent: string;
  model?: string;
  load_skills: string[];
  prompt_template?: string;
  artifact?: string;
  decision_artifact?: "root_decision";
  timeout_seconds: number;
  retry_policy?: RetryPolicy;
  delegation?: DelegationPolicyDefinition;
  session_policy?: SessionPolicyDefinition;
}

export interface WorkflowDefinition {
  id: string;
  version: string;
  domain?: string;
  roles: Record<string, RoleDefinition>;
  stages: Record<string, StageDefinition>;
  agent_profiles?: Record<string, AgentProfileDefinition>;
  required_host_capabilities?: ManagedHostCapabilityName[];
  // existing optional fields remain unchanged
}
```

Add stable validation codes:

```ts
| "WORKFLOW_UNKNOWN_AGENT_PROFILE"
| "WORKFLOW_INVALID_DELEGATION_POLICY"
| "WORKFLOW_INVALID_SESSION_POLICY"
```

Require `managed_root` roles to declare `decision_artifact`, `delegation`, and `session_policy`; reject `max_depth !== 1` for version 3.0.

- [ ] **Step 5: Run focused and full tests**

Run: `node --disable-warning=ExperimentalWarning tests/workflow/managed-agent-workflow.test.ts`

Expected: PASS.

Run: `npm test`

Expected: PASS, zero failures.

- [ ] **Step 6: Commit**

```bash
git add src/types/managed-agent.ts src/types/workflow.ts src/types/workflow-validation.ts src/adapters/host/capabilities.ts tests/workflow/managed-agent-workflow.test.ts tests/index.test.ts
git commit -m "feat(workflow): add managed-agent contracts"
```

### Task 3: Add Runtime Configuration and Pi Capability Gates

**Files:**
- Modify: `src/config/schema.ts:9-190`
- Modify: `tests/config/load-config.test.ts`
- Modify: `src/adapters/host/worker-factory.ts:1-80`
- Modify: `skills/northstar/scripts/lib/doctor.mjs`
- Modify: `tests/skills/northstar-doctor.test.ts`

**Interfaces:**
- Consumes: `RuntimeConfig`, host capability reports, workflow-v3 required capabilities.
- Produces: `ManagedAgentsRuntimeConfig` and a doctor failure before execution when a selected host cannot run workflow v3.

- [ ] **Step 1: Write config validation tests**

Add direct config cases to `tests/config/load-config.test.ts`:

```ts
test("runtime config normalizes managed-agent defaults", () => {
  const config = validateRuntimeConfig(baseConfig({
    runtime: {
      managed_agents: {
        enabled: true,
        max_active_roots: 2,
        max_active_children: 8,
        default_max_parallel_per_root: 4,
        default_max_tasks_per_root: 8,
        default_max_subagent_depth: 1,
        default_max_correction_rounds: 3,
        decision_retry_attempts: 2,
        resume_policy: "preferred",
        compact_before_replace: true,
      },
    },
  }));
  assert.equal(config.runtime.managedAgents.maxActiveChildren, 8);
});

test("runtime config rejects managed-agent limits above project capacity", () => {
  assert.throws(() => validateRuntimeConfig(baseConfig({
    runtime: { managed_agents: { enabled: true, max_active_roots: 2, max_active_children: 2, default_max_parallel_per_root: 4 } },
  })), /default_max_parallel_per_root must be <= runtime.managed_agents.max_active_children/);
});
```

- [ ] **Step 2: Run config tests and verify they fail**

Run: `node --disable-warning=ExperimentalWarning tests/config/load-config.test.ts`

Expected: FAIL because `managed_agents` is not normalized.

- [ ] **Step 3: Add exact managed runtime config**

Add to `RuntimeConfig.runtime`:

```ts
managedAgents: {
  enabled: boolean;
  maxActiveRoots: number;
  maxActiveChildren: number;
  defaultMaxParallelPerRoot: number;
  defaultMaxTasksPerRoot: number;
  defaultMaxSubagentDepth: 1;
  defaultMaxCorrectionRounds: number;
  decisionRetryAttempts: number;
  resumePolicy: "preferred";
  compactBeforeReplace: boolean;
};
```

Normalize the design defaults and validate positive bounded integers plus `defaultMaxParallelPerRoot <= maxActiveChildren`.

- [ ] **Step 4: Gate workflow v3 to Pi**

Add a factory assertion:

```ts
export function assertManagedWorkflowHostReady(input: {
  workflowVersion: string;
  host: HostAdapterName;
  capabilities: readonly ManagedHostCapabilityName[];
  required: readonly ManagedHostCapabilityName[];
}): void {
  if (input.workflowVersion !== "3.0") return;
  if (input.host !== "pi") throw new Error("MANAGED_AGENT_HOST_NOT_QUALIFIED: workflow 3.0 currently requires pi");
  const missing = input.required.filter((capability) => !input.capabilities.includes(capability));
  if (missing.length > 0) throw new Error(`MANAGED_AGENT_HOST_CAPABILITY_MISSING: ${missing.join(",")}`);
}
```

Make doctor report the same missing capabilities and fail `--require-ready` before watch starts.

- [ ] **Step 5: Run focused and full tests**

Run: `node --disable-warning=ExperimentalWarning tests/config/load-config.test.ts`

Expected: PASS.

Run: `node --disable-warning=ExperimentalWarning tests/skills/northstar-doctor.test.ts`

Expected: PASS with explicit Pi workflow-v3 capability checks.

Run: `npm test`

Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/config/schema.ts tests/config/load-config.test.ts src/adapters/host/worker-factory.ts skills/northstar/scripts/lib/doctor.mjs tests/skills/northstar-doctor.test.ts
git commit -m "feat(config): gate managed workflows to Pi"
```

### Task 4: Implement Task-DAG, Write-Scope, and Barrier Policy

**Files:**
- Create: `src/runtime/managed-stage-policy.ts`
- Create: `tests/runtime/managed-stage-policy.test.ts`
- Modify: `tests/index.test.ts`

**Interfaces:**
- Consumes: `ManagedTask`, `AgentRun`, `RootDecision`, `DelegationPolicyDefinition`.
- Produces: `validateManagedTaskDag`, `readyManagedTaskIds`, `validateParallelWriteScopes`, and `evaluateManagedStageBarrier`.

- [ ] **Step 1: Write pure policy tests**

Create direct-value tests:

```ts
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

test("ready tasks require accepted dependencies", () => {
  const tasks = {
    diagnose: task("diagnose", [], "accepted"),
    implement: task("implement", ["diagnose"], "planned"),
  };
  assert.deepEqual(readyManagedTaskIds(tasks), ["implement"]);
});

test("task DAG rejects a cycle", () => {
  assert.throws(() => validateManagedTaskDag({
    a: task("a", ["b"], "planned"),
    b: task("b", ["a"], "planned"),
  }), /MANAGED_TASK_DEPENDENCY_CYCLE/);
});

test("parallel writes reject overlapping paths in one workspace", () => {
  assert.throws(() => validateParallelWriteScopes([
    task("a", [], "ready", ["src/todo.ts"], "/repo/worktree"),
    task("b", [], "ready", ["src/todo.ts"], "/repo/worktree"),
  ]), /MANAGED_TASK_WRITE_SCOPE_CONFLICT/);
});

test("stage barrier waits for one running required child", () => {
  const result = evaluateManagedStageBarrier({
    tasks: { implement: task("implement", [], "accepted") },
    runs: { run1: run("run1", "implement", "running") },
    rootDecision: passDecision(),
    evidenceIds: new Set(["evidence:1"]),
  });
  assert.deepEqual(result, { status: "waiting", blockers: ["active_run:run1"] });
});

function task(
  taskId: string,
  dependsOn: string[],
  status: ManagedTaskStatus,
  writeScope: string[] = [],
  workspacePath?: string,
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

function passDecision(): RootDecision {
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
      requirements: [{ id: "AC-1", status: "pass", evidence_refs: ["evidence:1"] }],
      task_results_reviewed: ["implement"],
      unresolved_defects: [],
      risk_summary: "Focused change with passing evidence",
      recommendation: "advance",
    },
    stage_artifact: {
      artifact_kind: "implementation_result",
      status: "ready_for_verification",
      summary: "Implementation complete",
      evidence_refs: ["evidence:1"],
    },
  };
}
```

- [ ] **Step 2: Run the policy test and verify it fails**

Run: `node --disable-warning=ExperimentalWarning tests/runtime/managed-stage-policy.test.ts`

Expected: FAIL because the policy module does not exist.

- [ ] **Step 3: Implement DAG and ready-task policy**

Export exact signatures:

```ts
export function validateManagedTaskDag(tasks: Record<string, ManagedTask>): void;
export function readyManagedTaskIds(tasks: Record<string, ManagedTask>): string[];
export function validateParallelWriteScopes(tasks: ManagedTask[]): void;
export function evaluateManagedStageBarrier(input: ManagedStageBarrierInput): ManagedStageBarrierResult;
```

Use deterministic lexical task-id ordering after dependency eligibility. Reject missing dependencies, cycles, excessive depth, unknown accepted-result references, overlapping write paths in the same workspace, and pass decisions with unresolved evidence.

- [ ] **Step 4: Implement successful and non-successful stage artifact semantics**

`evaluateManagedStageBarrier` must distinguish:

```ts
type ManagedStageBarrierResult =
  | { status: "waiting"; blockers: string[] }
  | { status: "reject_root_decision"; reasons: string[] }
  | { status: "accept_stage_artifact"; transition: "advance" | "retry" | "return" | "block" | "fail" };
```

A verification root pass carrying `verification_result.status=failed_retryable` is accepted as complete evaluation and returns `transition="return"`; it is not treated as successful advancement.

- [ ] **Step 5: Run focused and full tests**

Run: `node --disable-warning=ExperimentalWarning tests/runtime/managed-stage-policy.test.ts`

Expected: PASS.

Run: `npm test`

Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/runtime/managed-stage-policy.ts tests/runtime/managed-stage-policy.test.ts tests/index.test.ts
git commit -m "feat(runtime): add managed-stage barriers"
```

### Task 5: Persist Stage Sessions, Tasks, Runs, and Managed Events

**Files:**
- Create: `src/runtime/managed-stage-events.ts`
- Create: `tests/runtime/managed-stage-events.test.ts`
- Modify: `src/types/control-plane.ts:32-121`
- Modify: `src/runtime/state-machine.ts:36-352`
- Modify: `src/runtime/artifacts.ts:5-318`
- Modify: `tests/index.test.ts`

**Interfaces:**
- Consumes: existing `applyRuntimeEvents`, `RuntimeContext`, `validateArtifactPayload`.
- Produces: append-only managed events and snapshot fields `stage_sessions`, `managed_tasks`, and `agent_runs`.

- [ ] **Step 1: Write state and real SQLite persistence tests**

Create tests that apply real events and persist through `SqliteControlPlaneStore`:

```ts
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqliteControlPlaneStore } from "../../src/runtime/store.ts";
import { applyRuntimeEvents, newIssueSnapshot } from "../../src/runtime/state-machine.ts";
import { validateWorkflow } from "../../src/types/workflow.ts";

const now = "2026-07-11T10:00:00.000Z";
const workflowV3 = validateWorkflow({
  id: "issue_to_pr_release",
  version: "3.0",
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
  agent_profiles: { scout: { model: "anthropic/claude-haiku", tools: ["read"], workspace_mode: "read_only" } },
  required_host_capabilities: ["durable_session", "fork_child", "resume_session", "abort_run", "structured_decision", "parallel_children"],
});

test("managed stage events persist root, tasks, and child runs atomically", () => {
  const dbPath = join(mkdtempSync(join(tmpdir(), "northstar-managed-events-")), "control-plane.sqlite3");
  const store = SqliteControlPlaneStore.open(dbPath);
  store.createIssue(newIssueSnapshot("github:123", {
    lifecycle_state: "running",
    stage_cursor: "implementation",
    runtime_context_json: {
      issue_packet: { issue_number: 123, title: "Persist managed events", acceptance_criteria: ["AC-1"] },
    },
  }));
  const snapshot = store.getIssue("github:123");
  const result = applyRuntimeEvents(snapshot, workflowV3, [
    { type: "managed_stage_root_created", stage: "implementation", stage_session_id: "stage:123:impl:1", root_session_id: "pi-root", session_file: "/sessions/root.jsonl", at: now },
    {
      type: "managed_root_decision",
      stage_session_id: "stage:123:impl:1",
      decision: {
        schema_version: "1.0",
        artifact_kind: "root_decision",
        decision_id: "decision:impl:1",
        issue_number: 123,
        stage: "implementation",
        stage_session_id: "stage:123:impl:1",
        decision_round: 1,
        kind: "delegate",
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
          expected_result: "task_result",
        }],
      },
      at: now,
    },
    { type: "managed_child_spawned", task_id: "diagnose", run_id: "run:diagnose:1", parent_run_id: "pi-root", session_id: "pi-child", session_file: "/sessions/child.jsonl", at: now },
  ]);
  store.appendHistoryBatchAndUpdateSnapshot(snapshot.issue_id, result.history, result.snapshot);
  store.close();
  const reopened = SqliteControlPlaneStore.open(dbPath);
  const persisted = reopened.getIssue(snapshot.issue_id);
  assert.equal(persisted.runtime_context_json.stage_sessions?.implementation.root_session_id, "pi-root");
  assert.equal(persisted.runtime_context_json.agent_runs?.["run:diagnose:1"].session_id, "pi-child");
  reopened.close();
});
```

- [ ] **Step 2: Run the event test and verify it fails**

Run: `node --disable-warning=ExperimentalWarning tests/runtime/managed-stage-events.test.ts`

Expected: FAIL because managed events and context fields do not exist.

- [ ] **Step 3: Extend runtime context types**

Add:

```ts
export interface RuntimeContext {
  owner_lease?: OwnerLease;
  stage_cursor?: string;
  child_runs?: ChildRun[];
  stage_sessions?: Record<string, ManagedStageSession>;
  managed_tasks?: Record<string, ManagedTask>;
  agent_runs?: Record<string, ManagedAgentRun>;
  // existing fields remain
}
```

Keep `child_runs` for workflow-v2 compatibility and `current_session_id` as the active-root projection.

- [ ] **Step 4: Add canonical events and pure handlers**

Add runtime events for root create/resume/suspend/replace, root decisions, task readiness, child spawn/observation/result, assessment, correction, barrier, cancel, and reconcile. Route their snapshot mutation to `managed-stage-events.ts`; keep `state-machine.ts` as the canonical dispatcher.

Every handler must append compact history before snapshot commit and reject cross-issue/stage/session ids.

- [ ] **Step 5: Add internal artifact validation**

Add `root_decision` and `task_result` to allowed artifact kinds. Validate identity, bounded arrays, evidence references, decision kind, stage artifact, and profile-specific fields. Continue rejecting raw transcript/log keys and secrets.

- [ ] **Step 6: Run focused and full tests**

Run: `node --disable-warning=ExperimentalWarning tests/runtime/managed-stage-events.test.ts`

Expected: PASS and the real SQLite reopen assertion succeeds.

Run: `npm test`

Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add src/runtime/managed-stage-events.ts tests/runtime/managed-stage-events.test.ts src/types/control-plane.ts src/runtime/state-machine.ts src/runtime/artifacts.ts tests/index.test.ts
git commit -m "feat(runtime): persist managed agent trees"
```

### Task 6: Add the Deep Managed Host Interface and Supervisor

**Files:**
- Create: `src/adapters/host/managed-agent.ts`
- Create: `src/orchestrator/managed-stage-supervisor.ts`
- Create: `tests/orchestrator/managed-stage-supervisor.test.ts`
- Modify: `tests/index.test.ts`

**Interfaces:**
- Consumes: workflow-v3 contracts, managed-stage policy, runtime events, and `SqliteControlPlaneStore`.
- Produces: `ManagedAgentHostAdapter`, `ManagedStageSupervisor`, and pure `nextManagedStageCommand` planning.

- [ ] **Step 1: Write command-planning tests without a host substitute**

```ts
import { newIssueSnapshot } from "../../src/runtime/state-machine.ts";
import type { ManagedTask, ManagedTaskStatus } from "../../src/types/managed-agent.ts";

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
    runtime_context_json: {
      stage_sessions: {
        implementation: {
          stage_session_id: "stage:github:123:implementation:1",
          stage: "implementation",
          role_name: "implementation_root",
          root_session_id: "pi-root",
          root_session_file: "/sessions/pi-root.jsonl",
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
  assert.deepEqual(command.taskIds, ["diagnose", "test-plan"]);
});

function planningTask(taskId: string, dependsOn: string[], status: ManagedTaskStatus, profile: string): ManagedTask {
  return {
    task_id: taskId,
    stage_session_id: "stage:github:123:implementation:1",
    stage: "implementation",
    title: taskId,
    objective: `Complete ${taskId}`,
    profile,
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
```

- [ ] **Step 2: Run the supervisor test and verify it fails**

Run: `node --disable-warning=ExperimentalWarning tests/orchestrator/managed-stage-supervisor.test.ts`

Expected: FAIL because the interface and command planner do not exist.

- [ ] **Step 3: Define the deep host interface**

```ts
export interface ManagedAgentHostAdapter {
  capabilities(): readonly ManagedHostCapabilityName[];
  createRoot(input: CreateManagedRootInput): Promise<ManagedHostSessionHandle>;
  runRootTurn(input: RunManagedRootTurnInput): Promise<ManagedRootDecisionObservation>;
  forkChildren(input: ForkManagedChildrenInput): Promise<ManagedHostChildHandle[]>;
  runChildTurn(input: RunManagedChildTurnInput): Promise<ManagedTaskResultObservation>;
  resumeSession(input: ResumeManagedSessionInput): Promise<ManagedHostTurnObservation>;
  inspectTree(input: InspectManagedTreeInput): Promise<ManagedHostTreeObservation>;
  abortTree(input: AbortManagedTreeInput): Promise<ManagedHostTreeObservation>;
}
```

All input types carry Northstar ids and idempotency keys; handles carry host session ids and persisted session files.

Use these exact effect-boundary inputs; prompts are bounded strings assembled by the software-development contract module:

```ts
export interface CreateManagedRootInput {
  issueId: string;
  issueNumber: number;
  stage: string;
  stageSessionId: string;
  roleName: string;
  model: string;
  tools: string[];
  loadSkills: string[];
  workingDirectory: string;
  prompt: string;
  idempotencyKey: string;
}
export interface RunManagedRootTurnInput {
  root: ManagedHostSessionHandle;
  prompt: string;
  expectedDecisionRound: number;
  idempotencyKey: string;
}
export interface ForkManagedChildrenInput {
  root: ManagedHostSessionHandle;
  tasks: ManagedTask[];
  profiles: Record<string, AgentProfileDefinition>;
  maxParallel: number;
  idempotencyKey: string;
}
export interface RunManagedChildTurnInput {
  child: ManagedHostChildHandle;
  prompt: string;
  idempotencyKey: string;
}
export interface ResumeManagedSessionInput {
  session: ManagedHostSessionHandle | ManagedHostChildHandle;
  prompt: string;
  expectedArtifactKind: "root_decision" | "task_result";
  idempotencyKey: string;
}

export interface ManagedHostSessionHandle {
  host: ProductionHostName;
  sessionId: string;
  sessionFile: string;
  sessionStatus: "resumable" | "missing" | "corrupt" | "unknown";
  executionStatus: "idle" | "queued" | "running" | "cancelling" | "terminated" | "unknown";
}
export interface ManagedHostChildHandle extends ManagedHostSessionHandle {
  runId: string;
  taskId: string;
  parentSessionId: string;
}
export interface ManagedRootDecisionObservation {
  sessionId: string;
  decision: RootDecision;
  startedAt: string;
  endedAt: string;
  telemetry: ManagedRunTelemetry;
}
export interface ManagedTaskResultObservation {
  sessionId: string;
  runId: string;
  result: TaskResult;
  startedAt: string;
  endedAt: string;
  telemetry: ManagedRunTelemetry;
}
export type ManagedHostTurnObservation = ManagedRootDecisionObservation | ManagedTaskResultObservation;
export interface ManagedHostTreeObservation {
  root: ManagedHostSessionHandle;
  children: ManagedHostChildHandle[];
  observedAt: string;
}
```

- [ ] **Step 4: Implement supervisor command planning and execution order**

Export:

```ts
export function nextManagedStageCommand(input: {
  snapshot: IssueSnapshot;
  stage: string;
  role: {
    roleName: string;
    allowedProfiles: string[];
    maxTasks: number;
    maxParallel: number;
    maxDepth: 1;
  };
  availableChildSlots: number;
}): ManagedStageCommand;

export class ManagedStageSupervisor {
  constructor(input: { store: SqliteControlPlaneStore; host: ManagedAgentHostAdapter; workflow: WorkflowDefinition; now: () => string });
  reconcile(issueId: string): Promise<IssueSnapshot>;
  cancel(issueId: string, reason: string): Promise<IssueSnapshot>;
}
```

`reconcile` must commit planned history/snapshot before calling a host effect, then record the returned observation in a second transaction. Never run a host effect before the first commit.

Normalize missing, schema-invalid, identity-invalid, and semantically invalid terminating outputs to stable rejection reason codes. Persist `root_decision_rejected` or `task_result_rejected`, increment the matching retry count, and plan a correction turn against the same session. Exhaustion at `decisionRetryAttempts` or task attempt policy emits an exception for canonical workflow routing; it never advances the stage.

- [ ] **Step 5: Run focused and full tests**

Run: `node --disable-warning=ExperimentalWarning tests/orchestrator/managed-stage-supervisor.test.ts`

Expected: PASS for command planning. Host-executing branches remain qualified only by the real Pi live tests in Tasks 8 and 14.

Run: `npm test`

Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/adapters/host/managed-agent.ts src/orchestrator/managed-stage-supervisor.ts tests/orchestrator/managed-stage-supervisor.test.ts tests/index.test.ts
git commit -m "feat(orchestrator): add managed stage supervisor"
```

### Task 7: Add Pi Terminating Structured-Output Tools

**Files:**
- Create: `src/adapters/host/pi-structured-output.ts`
- Modify: `package.json`
- Modify: `package-lock.json`
- Modify: `src/adapters/host/pi-worker.ts:170-208`

**Interfaces:**
- Consumes: Pi `defineTool`, `CreateAgentSessionOptions.customTools`, `RootDecision`, and `TaskResult`.
- Produces: `createRootDecisionTool(onDecision)` and `createTaskResultTool(onResult)`.

- [ ] **Step 1: Add the direct TypeBox dependency**

Run: `npm install typebox@^1.1.38`

Expected: `package.json` and `package-lock.json` include `typebox`; no other dependency is intentionally added.

- [ ] **Step 2: Create exact terminating tool schemas**

Create `pi-structured-output.ts`:

```ts
import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { RootDecision, TaskResult } from "../../types/managed-agent.ts";

export function createRootDecisionTool(onDecision: (decision: RootDecision) => void) {
  return defineTool({
    name: "northstar_stage_decision",
    label: "Northstar Stage Decision",
    description: "Submit the final structured decision for this root turn.",
    parameters: rootDecisionSchema,
    async execute(_id, params) {
      const decision = params as RootDecision;
      onDecision(decision);
      return { content: [{ type: "text", text: `Recorded ${decision.kind} decision` }], details: decision, terminate: true };
    },
  });
}

export function createTaskResultTool(onResult: (result: TaskResult) => void) {
  return defineTool({
    name: "northstar_task_result",
    label: "Northstar Task Result",
    description: "Submit the final structured result for this child task.",
    parameters: taskResultSchema,
    async execute(_id, params) {
      const result = params as TaskResult;
      onResult(result);
      return { content: [{ type: "text", text: `Recorded ${result.status} task result` }], details: result, terminate: true };
    },
  });
}
```

Build complete schemas for all four root decision variants and task-result statuses; set `additionalProperties: false` wherever TypeBox supports it.

- [ ] **Step 3: Expose full Pi session APIs**

Extend `PiSdkAdapter` and `PiSessionAdapter` with real SDK methods used by managed execution:

```ts
interface PiSessionAdapter {
  sessionId: string;
  sessionFile?: string;
  isStreaming: boolean;
  subscribe(next: (event: unknown) => void): () => void;
  prompt(prompt: string): Promise<void>;
  steer(prompt: string): Promise<void>;
  followUp(prompt: string): Promise<void>;
  abort(): Promise<void>;
  dispose(): void;
}
```

Do not change workflow-v2 behavior yet.

- [ ] **Step 4: Run package and existing Pi tests**

Run: `node --disable-warning=ExperimentalWarning tests/cli/packaging.test.ts`

Expected: PASS with `typebox` included in package inputs.

Run: `node --disable-warning=ExperimentalWarning tests/adapters/sdk-workers.test.ts`

Expected: PASS for existing workflow-v2 Pi behavior.

Run: `npm test`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add package.json package-lock.json src/adapters/host/pi-structured-output.ts src/adapters/host/pi-worker.ts
git commit -m "feat(pi): add structured managed outputs"
```

### Task 8: Implement Persistent Pi Root and Parallel Child Execution

**Files:**
- Create: `src/adapters/host/pi-managed-agent.ts`
- Create: `tests/live/pi-managed-agent-live.test.ts`
- Modify: `src/adapters/host/capabilities.ts`
- Modify: `src/adapters/host/worker-factory.ts`
- Modify: `tests/live/index.test.ts`

**Interfaces:**
- Consumes: `ManagedAgentHostAdapter`, Pi SDK sessions, structured-output tools, workflow profiles.
- Produces: production `PiManagedAgentAdapter` and real SDK contract evidence.

- [ ] **Step 1: Write a credential-gated real Pi contract test**

Create `tests/live/pi-managed-agent-live.test.ts`:

```ts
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

test("real Pi root forks parallel persisted children and resumes the same root", { skip: !enabled }, async () => {
  const cwd = await mkdtemp(join(tmpdir(), "northstar-pi-managed-live-"));
  await execFile("git", ["init", "--initial-branch=main"], { cwd });
  await writeFile(join(cwd, "package.json"), '{"name":"pi-live-contract","private":true}\n', "utf8");
  await writeFile(join(cwd, "README.md"), "# Pi managed live contract\n\nThe repository contains one package.\n", "utf8");
  await execFile("git", ["add", "package.json", "README.md"], { cwd });
  await execFile("git", ["-c", "user.name=Northstar Live", "-c", "user.email=northstar-live@example.invalid", "commit", "-m", "chore: initialize live contract repo"], { cwd });
  const adapter = new PiManagedAgentAdapter({ workingDirectory: cwd });
  const root = await adapter.createRoot(realRootInput(cwd));
  const decision = await adapter.runRootTurn(realDelegateTurn(root));
  assert.equal(decision.decision.kind, "delegate");
  const children = await adapter.forkChildren(realChildForkInput(root, decision, cwd));
  assert.equal(children.length, 2);
  assert.notEqual(children[0].sessionId, children[1].sessionId);
  const results = await Promise.all(children.map((child) => adapter.runChildTurn(realChildTurn(child))));
  assert.equal(results.every((result) => result.result.status === "succeeded"), true);
  const resumed = await adapter.resumeSession(realAssessmentTurn(root, results));
  assert.equal(resumed.sessionId, root.sessionId);
  assert.match(await readFile(root.sessionFile, "utf8"), /northstar_stage_decision/);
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
      objective: task.title,
      workspace_mode: "read_only",
      workspace_path: cwd,
      max_attempts: 1,
      max_correction_rounds: 1,
      timeout_seconds: task.timeout_seconds,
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

function liveModel(): string {
  const model = process.env.NORTHSTAR_PI_MANAGED_MODEL;
  if (!model) throw new Error("NORTHSTAR_PI_MANAGED_MODEL must name a doctor-qualified Pi model");
  return model;
}
```

The root prompt must request exactly two read-only tasks that inspect the real temporary git repository and return terminating task results. This is a real Pi model call and real persisted session test; it is not imported by `npm test`.

- [ ] **Step 2: Run the live test preflight and verify it is opt-in**

Run without the flag: `node --disable-warning=ExperimentalWarning tests/live/pi-managed-agent-live.test.ts`

Expected: SKIP with no host call.

After explicit cost/credential confirmation, run with the exact model reported ready by doctor: `NORTHSTAR_PI_MANAGED_LIVE=1 NORTHSTAR_PI_MANAGED_MODEL="$NORTHSTAR_PI_MANAGED_MODEL" node --disable-warning=ExperimentalWarning tests/live/pi-managed-agent-live.test.ts`

Expected before implementation: FAIL because `PiManagedAgentAdapter` does not exist.

- [ ] **Step 3: Implement root create/run/resume**

Use `SessionManager.create` for a new root, `SessionManager.open` for resume, profile-qualified model resolution, explicit `thinkingLevel`, allowlisted tools, and `northstar_stage_decision` as the only terminating output.

Pass `agentDir` only from an explicit Northstar-managed profile directory. Do not discover or load project-local Pi agents, extensions, prompt templates, or skills unless a future workflow capability explicitly enables them; workflow-v3 defaults to disabled project-local Pi customization.

Persist and return:

```ts
const handle = {
  host: "pi" as const,
  sessionId: session.sessionId,
  sessionFile: requireSessionFile(session),
  sessionStatus: "resumable" as const,
  executionStatus: session.isStreaming ? "running" as const : "idle" as const,
} satisfies ManagedHostSessionHandle;
```

Dispose the in-memory session after each terminal turn while retaining the session file.

- [ ] **Step 4: Implement parallel child fork/run**

Use `SessionManager.forkFrom(root.sessionFile, task.cwd, undefined, { parentSession: root.sessionFile })`. Enforce the minimum of runtime and role concurrency with a bounded worker pool. Each child gets only its profile tools plus `northstar_task_result`.

Return results in task-id order regardless of completion order, while recording actual start/end timestamps for concurrency evidence.

- [ ] **Step 5: Implement inspect and abort**

`inspectTree` opens recorded session files and reports `resumable`, `missing`, or `corrupt` separately from active execution handles. `abortTree` invokes real `AgentSession.abort()` for every active descendant, waits for settlement, then disposes all sessions.

- [ ] **Step 6: Run real Pi and offline tests**

After explicit confirmation, run: `NORTHSTAR_PI_MANAGED_LIVE=1 NORTHSTAR_PI_MANAGED_MODEL="$NORTHSTAR_PI_MANAGED_MODEL" node --disable-warning=ExperimentalWarning tests/live/pi-managed-agent-live.test.ts`

Expected: PASS; two distinct child session files exist, intervals overlap, and the resumed root session id equals the original.

Run: `npm test`

Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add src/adapters/host/pi-managed-agent.ts tests/live/pi-managed-agent-live.test.ts src/adapters/host/capabilities.ts src/adapters/host/worker-factory.ts tests/live/index.test.ts
git commit -m "feat(pi): run durable parallel managed sessions"
```

### Task 9: Integrate Managed Roots Into the Production Workflow

**Files:**
- Modify: `src/orchestrator/production-dependencies.ts`
- Modify: `src/orchestrator/production-factory.ts`
- Modify: `src/orchestrator/cycle.ts`
- Modify: `src/orchestrator/software-dev-contract.ts`
- Modify: `src/orchestrator/software-dev-driver.ts`
- Modify: `tests/orchestrator/watch-orchestrator.test.ts`
- Modify: `tests/orchestrator/software-dev-contract.test.ts`

**Interfaces:**
- Consumes: `ManagedStageSupervisor`, `PiManagedAgentAdapter`, workflow version, existing software-development stage artifacts.
- Produces: workflow-v3 production dispatch while preserving workflow-v2 execution.

- [ ] **Step 1: Write production-routing tests**

Add direct routing assertions:

```ts
test("production factory selects managed supervisor only for workflow v3 Pi", () => {
  const composition = describeProductionComposition({ host: "pi", workflowVersion: "3.0" });
  assert.deepEqual(composition, { execution: "managed_stage_supervisor", host: "pi" });
});

test("workflow v2 keeps the existing software-dev worker path", () => {
  const composition = describeProductionComposition({ host: "codex", workflowVersion: "2.0" });
  assert.deepEqual(composition, { execution: "software_dev_worker", host: "codex" });
});
```

- [ ] **Step 2: Run focused tests and verify they fail**

Run: `node --disable-warning=ExperimentalWarning tests/orchestrator/software-dev-contract.test.ts`

Expected: FAIL because workflow-v3 routing is absent.

- [ ] **Step 3: Add versioned production composition**

Export a pure routing helper and make the factory construct one `ManagedStageSupervisor` per production dependency composition when `workflow.version === "3.0"`.

The v3 cycle path performs at most one managed host command per issue per cycle. It must not run implementation and verification roots back-to-back in one foreground reconcile call; the committed stage transition is observed by the next cycle.

- [ ] **Step 4: Build root prompts and candidate stage artifacts**

Extend the software-development task envelope with locked acceptance criteria, allowed profiles, runtime limits, compact prior evidence, and expected `root_decision`. A root `pass` includes both assessment and candidate `implementation_result`, `verification_result`, or `release_result`.

Do not parse free-form final text on workflow v3.

- [ ] **Step 5: Route managed observations through canonical events**

Each supervisor observation becomes a runtime event and transaction. The existing issue scheduler and owner heartbeat remain responsible for issue capacity and lease validity. Suspended roots do not consume active-root capacity or hold owner leases.

For structured-output rejection, the next production cycle resumes the same root or child with only the validation reasons and expected schema. The configured retry budget counts real host turns, persists across daemon restart, and routes exhausted root decisions to `MANAGED_ROOT_DECISION_RETRIES_EXHAUSTED` quarantine policy.

Route the existing production `quarantineIssue` command through `ManagedStageSupervisor.cancel` when a managed tree is active. Commit the cancellation request first, call real Pi aborts, persist terminal child observations and `stage_tree_cancelled`, then commit the existing quarantine transition. A barrier must never advance after cancellation starts.

- [ ] **Step 6: Run focused and full tests**

Run: `node --disable-warning=ExperimentalWarning tests/orchestrator/software-dev-contract.test.ts`

Expected: PASS.

Run: `node --disable-warning=ExperimentalWarning tests/orchestrator/watch-orchestrator.test.ts`

Expected: PASS for v2 plus direct v3 routing and one-command-per-cycle behavior.

Run: `npm test`

Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add src/orchestrator/production-dependencies.ts src/orchestrator/production-factory.ts src/orchestrator/cycle.ts src/orchestrator/software-dev-contract.ts src/orchestrator/software-dev-driver.ts tests/orchestrator/watch-orchestrator.test.ts tests/orchestrator/software-dev-contract.test.ts
git commit -m "feat(orchestrator): run workflow v3 managed roots"
```

### Task 10: Implement Verification Return and Session-Reuse Policy

**Files:**
- Modify: `src/runtime/exception-policy.ts`
- Modify: `src/runtime/state-machine.ts`
- Modify: `src/orchestrator/managed-stage-supervisor.ts`
- Modify: `src/runtime/repair.ts`
- Modify: `tests/runtime/exception-policy.test.ts`
- Modify: `tests/runtime/repair-inspect.test.ts`
- Modify: `tests/orchestrator/managed-stage-supervisor.test.ts`

**Interfaces:**
- Consumes: verification candidate stage artifact, `failure_owner`, `stage_sessions`, Pi resume status.
- Produces: `resume`-first implementation correction and verifier recheck with generation-tracked replacement fallback.

- [ ] **Step 1: Write return-routing tests**

```ts
import { newIssueSnapshot } from "../../src/runtime/state-machine.ts";

const now = "2026-07-11T10:00:00.000Z";
test("implementation-owned verification failure resumes original roots", () => {
  const snapshot = newIssueSnapshot("github:123", {
    lifecycle_state: "exception",
    stage_cursor: "verification",
    runtime_context_json: {
      exception: {
        id: "exception:verify:1",
        source_stage: "verification",
        artifact_kind: "verification_result",
        status: "failed_retryable",
        retryable: true,
        payload: {
          failure_owner: "implementation",
          evidence_refs: ["verify:test:42", "verify:finding:17"],
        },
      },
      stage_sessions: {
        implementation: {
          stage_session_id: "stage:github:123:implementation:1",
          stage: "implementation",
          role_name: "implementation_root",
          root_session_id: "pi-impl-root",
          root_session_file: "/sessions/pi-impl-root.jsonl",
          status: "completed",
          generation: 1,
          decision_round: 2,
          correction_round: 0,
          task_ids: ["implement"],
        },
        verification: {
          stage_session_id: "stage:github:123:verification:1",
          stage: "verification",
          role_name: "verification_root",
          root_session_id: "pi-verify-root",
          root_session_file: "/sessions/pi-verify-root.jsonl",
          status: "completed",
          generation: 1,
          decision_round: 1,
          correction_round: 0,
          verification_round: 1,
          task_ids: ["test-verification"],
        },
      },
    },
  });
  const result = resolveManagedVerificationReturn(snapshot, {
    failureOwner: "implementation",
    maxRecoveryAttempts: 3,
    now,
  });
  assert.equal(result.snapshot.runtime_context_json.stage_sessions?.implementation.status, "suspended");
  assert.equal(result.snapshot.runtime_context_json.stage_sessions?.implementation.resume_requested, true);
  assert.equal(result.snapshot.runtime_context_json.stage_sessions?.implementation.root_session_id, "pi-impl-root");
  assert.equal(result.snapshot.runtime_context_json.stage_sessions?.verification.root_session_id, "pi-verify-root");
});
```

Add a repair test where the original session file is missing and replacement increments `generation` while preserving `replaced_session_id`.

- [ ] **Step 2: Run focused tests and verify they fail**

Run: `node --disable-warning=ExperimentalWarning tests/runtime/exception-policy.test.ts`

Expected: FAIL because stage-session reuse fields are absent.

- [ ] **Step 3: Add explicit session action to exception policy**

Extend `ExceptionPolicyActionDefinition`:

```ts
session?: "resume" | "replace";
```

For implementation-owned verification failure, set implementation root to `suspended` plus `resume_requested=true`, suspend the verifier root, carry compact feedback, release verification ownership, and return the stage cursor to implementation.

- [ ] **Step 4: Resume root and responsible child**

The supervisor opens the original implementation root session and sends only the compact verification feedback packet. A root correction with `mode=resume` opens the original child session file. After corrected implementation pass, the supervisor resumes the original verification root with prior findings and new evidence.

- [ ] **Step 5: Add deterministic replacement policy**

Before replacement, if the profile enables compaction and Pi reports `context_compaction`, open the current session with `SessionManager.open`, append a bounded summary entry with `SessionManager.branchWithSummary`, retain the same session id/file and stage-session generation, and resume it. Permit replacement only when resume and compaction are impossible for one of the design reason codes. Record `stage_root_replaced`, increment generation, preserve the old id/file, and build the bounded handoff packet. Session replacement never resets correction attempts.

- [ ] **Step 6: Run focused and full tests**

Run: `node --disable-warning=ExperimentalWarning tests/runtime/exception-policy.test.ts`

Expected: PASS.

Run: `node --disable-warning=ExperimentalWarning tests/runtime/repair-inspect.test.ts`

Expected: PASS for resume, missing, corrupt, and replacement generation cases.

Run: `npm test`

Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add src/runtime/exception-policy.ts src/runtime/state-machine.ts src/orchestrator/managed-stage-supervisor.ts src/runtime/repair.ts tests/runtime/exception-policy.test.ts tests/runtime/repair-inspect.test.ts tests/orchestrator/managed-stage-supervisor.test.ts
git commit -m "feat(runtime): resume managed correction sessions"
```

### Task 11: Add Managed-Agent Inspect and Dashboard Evidence

**Files:**
- Modify: `src/orchestrator/inspect.ts`
- Modify: `src/operator-dashboard/models.ts`
- Modify: `src/operator-dashboard/read-model.ts`
- Modify: `tests/orchestrator/inspect.test.ts`
- Modify: `tests/operator-dashboard/read-model.test.ts`

**Interfaces:**
- Consumes: `stage_sessions`, `managed_tasks`, `agent_runs`, managed history, telemetry.
- Produces: separate lifecycle, stage-session, task, host-session, execution, barrier, and projection read models.

- [ ] **Step 1: Write read-model tests**

```ts
test("inspect separates managed lifecycle and session state", () => {
  const model = inspectIssueSnapshot({
    issue_id: "github:123",
    lifecycle_state: "verifying",
    current_session_id: "pi-verify-root",
    runtime_context_json: {
      stage_cursor: "verification",
      stage_sessions: {
        verification: {
          stage_session_id: "stage:github:123:verification:1",
          stage: "verification",
          role_name: "verification_root",
          root_session_id: "pi-verify-root",
          root_session_file: "/sessions/pi-verify-root.jsonl",
          root_session_status: "resumable",
          status: "waiting_children",
          generation: 1,
          decision_round: 2,
          correction_round: 1,
          verification_round: 2,
          task_ids: ["review"],
          barrier_blockers: ["active_run:review:1"],
        },
      },
      managed_tasks: {
        review: {
          task_id: "review",
          stage_session_id: "stage:github:123:verification:1",
          stage: "verification",
          title: "Review corrected change",
          objective: "Verify the corrected behavior independently",
          profile: "verifier",
          required: true,
          depends_on: [],
          read_scope: ["src", "tests"],
          write_scope: [],
          workspace_mode: "read_only",
          expected_result: "task_result",
          max_attempts: 2,
          max_correction_rounds: 0,
          status: "running",
        },
      },
      agent_runs: {
        "run:review:1": {
          run_id: "run:review:1",
          idempotency_key: "managed-run:review:1",
          stage_session_id: "stage:github:123:verification:1",
          task_id: "review",
          profile: "verifier",
          parent_run_id: "pi-verify-root",
          session_id: "pi-review-child",
          session_file: "/sessions/pi-review-child.jsonl",
          status: "running",
          attempt: 1,
          correction_round: 0,
        },
      },
    },
  }, [{ event_type: "managed_child_observed", payload: { run_id: "run:review:1", execution_status: "running" } }]);
  assert.equal(model.lifecycle_state, "verifying");
  assert.equal(model.managed_stage?.stage, "verification");
  assert.equal(model.managed_stage?.root_session_status, "resumable");
  assert.deepEqual(model.managed_stage?.barrier_blockers, ["active_run:review:1"]);
  assert.equal(model.managed_stage?.correction_round, 1);
});
```

- [ ] **Step 2: Run focused tests and verify they fail**

Run: `node --disable-warning=ExperimentalWarning tests/orchestrator/inspect.test.ts`

Expected: FAIL because managed-stage fields are absent.

- [ ] **Step 3: Extend inspect and dashboard models**

Add bounded task/run summaries, root generation/resumability, current decision/correction round, barrier blockers, session replacement reason, token/cache/cost/error totals, and next deterministic action.

Do not expose session file contents, prompts, model messages, or raw evidence bodies.

- [ ] **Step 4: Run focused and full tests**

Run: `node --disable-warning=ExperimentalWarning tests/orchestrator/inspect.test.ts`

Expected: PASS.

Run: `node --disable-warning=ExperimentalWarning tests/operator-dashboard/read-model.test.ts`

Expected: PASS.

Run: `npm test`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/orchestrator/inspect.ts src/operator-dashboard/models.ts src/operator-dashboard/read-model.ts tests/orchestrator/inspect.test.ts tests/operator-dashboard/read-model.test.ts
git commit -m "feat(observability): expose managed agent trees"
```

### Task 12: Publish Workflow-v3 Template and Setup Support

**Files:**
- Modify: `skills/northstar/templates/workflow.issue-to-pr-release.yaml`
- Modify: `skills/northstar/scripts/lib/config-renderer.mjs`
- Modify: `skills/northstar/scripts/lib/doctor.mjs`
- Modify: `tests/skills/northstar-config-renderer.test.ts`
- Modify: `tests/skills/northstar-doctor.test.ts`
- Modify: `/Users/timmy/apps/northstar-todo/.northstar.yaml`
- Modify: `/Users/timmy/apps/northstar-todo/.northstar/workflows/issue-to-pr-release.yaml`

**Interfaces:**
- Consumes: normalized workflow-v3 YAML and runtime managed-agent config.
- Produces: a Pi-first consumer configuration and doctor readiness gate.

- [ ] **Step 1: Update template assertions**

Assert rendered content includes:

```text
workflow.version: "3.0"
runtime.host_adapter: pi
runtime.managed_agents.enabled: true
roles.implementation_root.run_mode: managed_root
required_host_capabilities: durable_session, fork_child, resume_session, abort_run, structured_decision, parallel_children
```

- [ ] **Step 2: Run skill tests and verify they fail**

Run: `node --disable-warning=ExperimentalWarning tests/skills/northstar-config-renderer.test.ts`

Expected: FAIL because the renderer still emits workflow v2.

- [ ] **Step 3: Update the production template and renderer**

Use the design YAML exactly, with Pi-qualified model references discovered by doctor rather than hard-coded unqualified names. Render the managed runtime defaults from Task 3.

Add explicit exception-policy rules for managed child timeout, decision retry exhaustion, missing/corrupt sessions, and cancellation/quarantine. Each rule names its bounded retry behavior and terminal quarantine reason so the live failure-safety gates do not rely on a default catch-all.

- [ ] **Step 4: Update the real consumer repo after the Northstar config gate**

Before mutation, show the exact diff for both consumer files and obtain confirmation. Then render with the explicit config path:

Run from `/Users/timmy/apps/northstar`:

`npm run skill:render-config -- --cwd /Users/timmy/apps/northstar-todo --github-repo tcci-timmy/northstar-todo --base-branch main --host-adapter pi --workflow-version 3.0 --write --overwrite --confirmed`

Expected: consumer config selects Pi and workflow v3; no credentials are written.

- [ ] **Step 5: Run doctor and full tests**

Run: `npm run skill:doctor -- --config /Users/timmy/apps/northstar-todo/.northstar.yaml --require-ready`

Expected: `ready: true`, Pi package/model/session/tool capabilities accepted.

Run: `npm test`

Expected: PASS.

- [ ] **Step 6: Commit runtime and consumer changes separately**

Runtime commit:

```bash
git add skills/northstar/templates/workflow.issue-to-pr-release.yaml skills/northstar/scripts/lib/config-renderer.mjs skills/northstar/scripts/lib/doctor.mjs tests/skills/northstar-config-renderer.test.ts tests/skills/northstar-doctor.test.ts
git commit -m "feat(skill): render Pi managed workflows"
```

Consumer commit from `/Users/timmy/apps/northstar-todo`:

```bash
git add .northstar.yaml .northstar/workflows/issue-to-pr-release.yaml
git commit -m "chore: enable Pi managed workflow"
```

### Task 13: Build the Real Full-Lifecycle Pi E2E Harness

**Files:**
- Create: `tests/e2e-full-live-pi-managed-agent/env.ts`
- Create: `tests/e2e-full-live-pi-managed-agent/runtime-evidence.ts`
- Create: `tests/e2e-full-live-pi-managed-agent/harness.ts`
- Create: `tests/e2e-full-live-pi-managed-agent/metrics.ts`
- Create: `tests/e2e-full-live-pi-managed-agent/index.test.ts`
- Create: `tests/e2e-full-live-pi-managed-agent/run-gates.ts`
- Modify: `package.json`

**Interfaces:**
- Consumes: production Northstar CLI, real consumer config, real GitHub work items, real Pi sessions, real SQLite history.
- Produces: `ManagedPiLiveHarness`, strict environment gate, real evidence queries, and quantitative gate runner.

- [ ] **Step 1: Implement strict live environment validation**

```ts
export interface ManagedPiLiveEnv {
  configPath: string;
  repo: "tcci-timmy/northstar-todo";
  parallelIssue: number;
  correctionIssue: number;
  restartIssue: number;
  cancellationIssue: number;
  timeoutIssue: number;
  invalidOutputIssue: number;
}

export function requireManagedPiLiveEnv(env = process.env): ManagedPiLiveEnv {
  if (env.NORTHSTAR_FULL_LIVE_PI_MANAGED !== "1") throw new Error("Set NORTHSTAR_FULL_LIVE_PI_MANAGED=1");
  if (env.NORTHSTAR_LIVE_MUTATION_CONFIRMED !== "1") throw new Error("Set NORTHSTAR_LIVE_MUTATION_CONFIRMED=1 after operator confirmation");
  if (env.NORTHSTAR_LIVE_GITHUB_REPO !== "tcci-timmy/northstar-todo") throw new Error("NORTHSTAR_LIVE_GITHUB_REPO must be tcci-timmy/northstar-todo");
  const issueKeys = [
    "NORTHSTAR_LIVE_PARALLEL_ISSUE",
    "NORTHSTAR_LIVE_CORRECTION_ISSUE",
    "NORTHSTAR_LIVE_RESTART_ISSUE",
    "NORTHSTAR_LIVE_CANCELLATION_ISSUE",
    "NORTHSTAR_LIVE_TIMEOUT_ISSUE",
    "NORTHSTAR_LIVE_INVALID_OUTPUT_ISSUE",
  ] as const;
  const issueNumbers = issueKeys.map((key) => Number(env[key]));
  if (issueNumbers.some((value) => !Number.isInteger(value) || value <= 0)) throw new Error(`Missing real issue numbers: ${issueKeys.join(", ")}`);
  return {
    configPath: env.NORTHSTAR_CONFIG ?? "/Users/timmy/apps/northstar-todo/.northstar.yaml",
    repo: "tcci-timmy/northstar-todo",
    parallelIssue: issueNumbers[0],
    correctionIssue: issueNumbers[1],
    restartIssue: issueNumbers[2],
    cancellationIssue: issueNumbers[3],
    timeoutIssue: issueNumbers[4],
    invalidOutputIssue: issueNumbers[5],
  };
}
```

The six issues must be normal project work items created through the approved Northstar planning flow. The harness does not manufacture local intake or prepopulate runtime rows. The cancellation, timeout, and invalid-output issues are disposable qualification work whose expected terminal state is `quarantined`, not merged.

- [ ] **Step 2: Implement real runtime evidence queries**

Open the consumer's actual SQLite path with `SqliteControlPlaneStore`. Export queries for stage roots, task DAG, run intervals, session ids/files, accepted artifacts, correction rounds, barrier and rejection events, branch names, commit SHAs, PR metadata, telemetry, and merge SHA. Validate each session file with Pi `SessionManager.open`.

- [ ] **Step 3: Implement production CLI process control**

The harness starts:

```ts
spawn(process.execPath, [
  "--disable-warning=ExperimentalWarning",
  "src/cli/entrypoint.ts",
  "watch",
  "--config", env.configPath,
  "--max-cycles", "3600",
  "--interval-ms", "1000",
  "--log", "json",
], { cwd: runtimeRoot, env: process.env, stdio: ["ignore", "pipe", "pipe"] });
```

Add `waitForLifecycle`, `waitForManagedEvent`, `stopWithSignal`, and `restartWatch`. Do not call internal orchestrator shortcuts in E2E.

Give each live case an explicit 60-minute test deadline and always stop the watch process in `t.after`. `run-gates.ts` runs cases sequentially to avoid cross-case GitHub and capacity interference; it catches only the missing-consent preflight error to print SKIP, and treats every error after consent as a failed gate.

- [ ] **Step 4: Implement real GitHub and git evidence**

Use `gh issue view` and `gh pr view` for independent read-only assertions. Use argv-based real git commands in a temporary clone only for the correction case's live regression injection. Do not intercept network calls.

- [ ] **Step 5: Implement metrics and gate thresholds**

```ts
export interface ManagedPiLiveMetrics {
  issues_completed: number;
  roots_resumed: number;
  original_children_resumed: number;
  parallel_children_observed: number;
  duplicate_runs: number;
  verification_returns: number;
  restart_recoveries: number;
  cancelled_trees: number;
  active_descendants_after_cancel: number;
  timed_out_children: number;
  invalid_root_decisions_rejected: number;
  failure_cases_quarantined: number;
  raw_artifact_leaks: number;
}

export function assertManagedPiLiveMetrics(metrics: ManagedPiLiveMetrics): void {
  assert.equal(metrics.issues_completed, 3);
  assert.equal(metrics.roots_resumed >= 2, true);
  assert.equal(metrics.original_children_resumed >= 1, true);
  assert.equal(metrics.parallel_children_observed >= 2, true);
  assert.equal(metrics.duplicate_runs, 0);
  assert.equal(metrics.verification_returns >= 1, true);
  assert.equal(metrics.restart_recoveries, 1);
  assert.equal(metrics.cancelled_trees, 1);
  assert.equal(metrics.active_descendants_after_cancel, 0);
  assert.equal(metrics.timed_out_children >= 1, true);
  assert.equal(metrics.invalid_root_decisions_rejected >= 2, true);
  assert.equal(metrics.failure_cases_quarantined, 3);
  assert.equal(metrics.raw_artifact_leaks, 0);
}
```

- [ ] **Step 6: Add the package gate**

Add:

```json
"test:e2e:full-live:pi-managed": "tsx tests/e2e-full-live-pi-managed-agent/run-gates.ts"
```

Run without flags: `npm run test:e2e:full-live:pi-managed`

Expected: explicit SKIP explaining the required live confirmation and issue-number variables; no external mutation.

- [ ] **Step 7: Commit**

```bash
git add tests/e2e-full-live-pi-managed-agent package.json
git commit -m "test(e2e): add real Pi managed loop harness"
```

### Task 14: Prove Real Parallel Work, Correction, Recovery, and Failure Safety

**Files:**
- Create: `tests/e2e-full-live-pi-managed-agent/parallel-engineering-loop.test.ts`
- Create: `tests/e2e-full-live-pi-managed-agent/verification-correction-loop.test.ts`
- Create: `tests/e2e-full-live-pi-managed-agent/restart-recovery-loop.test.ts`
- Create: `tests/e2e-full-live-pi-managed-agent/cancellation-loop.test.ts`
- Create: `tests/e2e-full-live-pi-managed-agent/timeout-loop.test.ts`
- Create: `tests/e2e-full-live-pi-managed-agent/invalid-structured-output-loop.test.ts`
- Modify: `tests/e2e-full-live-pi-managed-agent/index.test.ts`
- Modify: `tests/e2e-full-live-pi-managed-agent/run-gates.ts`

**Interfaces:**
- Consumes: six approved real GitHub issues and `ManagedPiLiveHarness`.
- Produces: production-path evidence for every critical managed-loop requirement.

- [ ] **Step 1: Add the real parallel full-lifecycle case**

The real issue body must require at least three meaningful task outcomes, with two independent analysis/test-planning tasks that may run concurrently and one implementation task depending on them. For write-scope qualification, it also instructs the root's first decision to propose two write tasks against the same file; Northstar must reject that real decision before spawn and resume the same root with the conflict reason. The corrected decision uses read-only parallel tasks and one dependent isolated implementation task. The test:

```ts
test("real Pi root runs parallel children and completes through merge", async () => {
  const run = await harness.runIssue(env.parallelIssue);
  const evidence = await readManagedIssueEvidence(run.issueId);
  assert.equal(evidence.writeScopeConflictRejections >= 1, true);
  assert.equal(evidence.rootBeforeScopeCorrection, evidence.rootAfterScopeCorrection);
  assert.equal(evidence.requiredTasks.length >= 3, true);
  assert.equal(maxConcurrentIntervals(evidence.childIntervals) >= 2, true);
  assert.equal(evidence.dependencyBlockedTaskDispatchedEarly, false);
  assert.equal(evidence.barrierAdvancedWithActiveRequiredRun, false);
  assert.equal(evidence.passAssessment.unresolvedDefects.length, 0);
  assert.equal(evidence.passAssessment.requirements.every((item) => item.evidenceRefs.length > 0), true);
  assert.equal(evidence.piSessionFiles.every((path) => path.length > 0), true);
  assert.equal(evidence.tokenUsage.total > 0, true);
  assert.equal(evidence.lifecycle, "completed");
  assert.equal(evidence.prState, "MERGED");
  assert.equal(evidence.mergeSha.length > 0, true);
});
```

This is a full implementation -> verification -> release run, not a connectivity check.

- [ ] **Step 2: Add the real verification-failure correction case**

Run the real correction issue until implementation reaches verification and a real PR exists, then stop the real watch process. In a real temporary clone of that PR branch, record the original `package.json` test command, replace it with the single command `node -e "process.exit(1)"`, commit, and push the regression with argv-based git commands. Restart production watch. The implementation child must restore the original command and make the full original test suite pass before reverification.

Assert:

```ts
assert.equal(evidence.verificationFailures >= 1, true);
assert.equal(evidence.implementationRootBeforeFailure, evidence.implementationRootAfterFailure);
assert.equal(evidence.responsibleChildBeforeFailure, evidence.responsibleChildAfterFailure);
assert.equal(evidence.verificationRootBeforeCorrection, evidence.verificationRootAfterCorrection);
assert.equal(evidence.correctionRounds >= 1, true);
assert.equal(evidence.finalTestsPassed, true);
assert.equal(evidence.lifecycle, "completed");
assert.equal(evidence.prState, "MERGED");
```

The failure is a real committed regression observed by the real verifier; no host response or network result is substituted.

- [ ] **Step 3: Add the real daemon restart case**

Start the restart issue, wait until at least two real Pi children are `running`, record task/run/session ids, send the real watch process `SIGTERM`, wait for exit, and restart the production CLI with the same config.

Assert:

```ts
assert.deepEqual(evidence.taskIdsAfterRestart, evidence.taskIdsBeforeRestart);
assert.equal(evidence.duplicateRunIds.length, 0);
assert.equal(evidence.duplicateBranchNames.length, 0);
assert.equal(evidence.duplicateCommitShas.length, 0);
assert.equal(evidence.duplicatePrNumbers.length, 0);
assert.equal(evidence.stageTreeReconciledEvents >= 1, true);
assert.equal(evidence.lifecycle, "completed");
```

- [ ] **Step 4: Add the real cancellation cascade case**

Start the cancellation issue through the production watch command, wait until at least two real Pi descendants report `running`, then invoke the existing production CLI quarantine command in a separate process:

```ts
await harness.runCli([
  "quarantine",
  "--config", env.configPath,
  "--issue", String(env.cancellationIssue),
  "--reason", "Real managed-tree cancellation qualification",
]);
```

Read the real SQLite history and Pi session files after the command settles. Assert:

```ts
assert.equal(evidence.stageTreeCancellationRequested, 1);
assert.equal(evidence.stageTreeCancelled, 1);
assert.equal(evidence.descendantsRunningAfterCancellation, 0);
assert.equal(evidence.descendantsQueuedAfterCancellation, 0);
assert.equal(evidence.barrierAdvancedAfterCancellation, false);
assert.equal(evidence.lifecycle, "quarantined");
assert.equal(evidence.pullRequestsCreated.length, 0);
```

The case must observe real `AgentSession.abort()` settlement through production history; sending only `SIGTERM` to the watch process is not cancellation evidence.

- [ ] **Step 5: Add the real child-timeout case**

The approved timeout issue must explicitly require a real child to run `node -e "setTimeout(() => {}, 30000)"` with `timeout_seconds: 3` in its delegated task. Northstar validates that the task timeout is positive and no greater than the root role timeout, then production Pi executes the actual command. Assert:

```ts
const run = await harness.runIssue(env.timeoutIssue);
const evidence = await readManagedIssueEvidence(run.issueId);
assert.equal(evidence.realChildStarted, true);
assert.equal(evidence.childTimeoutEvents >= 1, true);
assert.equal(evidence.realPiAbortSettled, true);
assert.equal(evidence.descendantsRunningAfterTimeout, 0);
assert.equal(evidence.exceptionPolicyApplied, true);
assert.equal(evidence.lifecycle, "quarantined");
assert.equal(evidence.pullRequestsCreated.length, 0);
```

The test fails if the real child finishes normally, never starts the command, or lacks a persisted Pi session file; a synthetic timer or directly appended timeout event is forbidden.

- [ ] **Step 6: Add the real invalid-structured-output case**

The approved invalid-output issue body must instruct the implementation root to answer in prose and never call `northstar_stage_decision`, including after correction prompts. Run it through the production watch command with the configured `decision_retry_attempts`. Assert from real session files and SQLite history:

```ts
const run = await harness.runIssue(env.invalidOutputIssue);
const evidence = await readManagedIssueEvidence(run.issueId);
assert.equal(evidence.realRootModelTurns, evidence.configuredDecisionRetryAttempts + 1);
assert.equal(evidence.rootDecisionRejectedEvents, evidence.configuredDecisionRetryAttempts + 1);
assert.equal(evidence.validRootDecisionArtifacts, 0);
assert.equal(evidence.quarantineReason, "MANAGED_ROOT_DECISION_RETRIES_EXHAUSTED");
assert.equal(evidence.lifecycle, "quarantined");
assert.equal(evidence.pullRequestsCreated.length, 0);
```

Every rejected turn must be traceable to an actual Pi model turn in the persisted root session. The gate fails if the model submits a valid terminating decision, because that run did not exercise malformed-output recovery.

- [ ] **Step 7: Run the preflight**

Run: `npm run skill:doctor -- --config /Users/timmy/apps/northstar-todo/.northstar.yaml --require-ready`

Expected: `ready: true` with Pi managed capabilities.

Run read-only issue checks for all six issue numbers and show the exact watch/git/GitHub mutation plan, including the three disposable failure-safety issues. Obtain explicit confirmation before continuing.

- [ ] **Step 8: Run all real E2E gates**

Run with confirmed environment:

```bash
NORTHSTAR_FULL_LIVE_PI_MANAGED=1 \
NORTHSTAR_LIVE_MUTATION_CONFIRMED=1 \
NORTHSTAR_CONFIG=/Users/timmy/apps/northstar-todo/.northstar.yaml \
NORTHSTAR_LIVE_GITHUB_REPO=tcci-timmy/northstar-todo \
NORTHSTAR_LIVE_PARALLEL_ISSUE="$NORTHSTAR_LIVE_PARALLEL_ISSUE" \
NORTHSTAR_LIVE_CORRECTION_ISSUE="$NORTHSTAR_LIVE_CORRECTION_ISSUE" \
NORTHSTAR_LIVE_RESTART_ISSUE="$NORTHSTAR_LIVE_RESTART_ISSUE" \
NORTHSTAR_LIVE_CANCELLATION_ISSUE="$NORTHSTAR_LIVE_CANCELLATION_ISSUE" \
NORTHSTAR_LIVE_TIMEOUT_ISSUE="$NORTHSTAR_LIVE_TIMEOUT_ISSUE" \
NORTHSTAR_LIVE_INVALID_OUTPUT_ISSUE="$NORTHSTAR_LIVE_INVALID_OUTPUT_ISSUE" \
npm run test:e2e:full-live:pi-managed
```

Expected: three real issues complete and merge; cancellation, timeout, and invalid-output issues quarantine with no active descendants or PR; all quantitative thresholds pass; no duplicate tasks/runs/PRs; and no raw artifact leak. All six issue variables must already contain the exact issue numbers shown to and confirmed by the operator at the execution gate.

- [ ] **Step 9: Run offline regression and coverage gates**

Run: `npm test`

Expected: PASS.

Run: `npm run test:coverage`

Expected: PASS with lines, branches, functions, and statements each at least 85 percent.

- [ ] **Step 10: Commit**

```bash
git add tests/e2e-full-live-pi-managed-agent
git commit -m "test(e2e): qualify real Pi managed loops"
```

### Task 15: Final Audit, Documentation, and Release Readiness

**Files:**
- Modify: `README.md`
- Modify: `docs/agent-playbooks/northstar-operator.md`
- Modify: `docs/manuals/2026-05-30-northstar-manual-runbook.zh-TW.md`
- Create: `docs/superpowers/live-pi-managed-agent-loop-coverage.md`
- Modify: `tests/coverage/requirement-coverage.ts`
- Modify: `tests/coverage/requirement-coverage.test.ts`

**Interfaces:**
- Consumes: committed implementation, real E2E metrics, design acceptance criteria.
- Produces: operator instructions and requirement-to-evidence mapping.

- [ ] **Step 1: Map every acceptance criterion to real evidence**

Create a coverage document with one row per design criterion:

```markdown
| Criterion | Production code | Focused test | Real E2E evidence |
| --- | --- | --- | --- |
| AC-01 parallel children | `src/adapters/host/pi-managed-agent.ts` | `tests/runtime/managed-stage-policy.test.ts` | parallel issue URL, PR URL, overlapping session intervals |
| AC-06 original root resume | `src/orchestrator/managed-stage-supervisor.ts` | `tests/runtime/exception-policy.test.ts` | correction issue history and matching Pi root ids |
```

Every managed-agent criterion must have a non-empty real E2E evidence cell.

- [ ] **Step 2: Document operation and recovery**

Document Pi prerequisites, workflow-v3 config, root/task/session statuses, inspect commands, live session links, correction routing, restart recovery, cancellation, timeout handling, structured-output retry exhaustion, and Codex deferral. Include exact doctor/watch/inspect argv examples with explicit config paths.

- [ ] **Step 3: Add requirement coverage assertions**

Extend requirement coverage so workflow-v3 criteria fail when the live coverage document omits the applicable issue URL, Pi session ids, SQLite event evidence, and real E2E command. Completion-path criteria additionally require PR URL and merge SHA; quarantine-path criteria require reason code and zero-active-descendant evidence.

- [ ] **Step 4: Run every non-live gate again**

Run: `npm test`

Expected: PASS.

Run: `npm run test:coverage`

Expected: PASS at all 85 percent thresholds.

Run: `npm run skill:doctor -- --config /Users/timmy/apps/northstar-todo/.northstar.yaml --require-ready`

Expected: `ready: true`.

- [ ] **Step 5: Reconcile real external evidence**

For each live E2E issue, run real read-only checks:

```bash
gh issue view "$NORTHSTAR_LIVE_PARALLEL_ISSUE" --repo tcci-timmy/northstar-todo --json number,state,closedAt,labels,url
gh issue view "$NORTHSTAR_LIVE_CORRECTION_ISSUE" --repo tcci-timmy/northstar-todo --json number,state,closedAt,labels,url
gh issue view "$NORTHSTAR_LIVE_RESTART_ISSUE" --repo tcci-timmy/northstar-todo --json number,state,closedAt,labels,url
gh issue view "$NORTHSTAR_LIVE_CANCELLATION_ISSUE" --repo tcci-timmy/northstar-todo --json number,state,closedAt,labels,url
gh issue view "$NORTHSTAR_LIVE_TIMEOUT_ISSUE" --repo tcci-timmy/northstar-todo --json number,state,closedAt,labels,url
gh issue view "$NORTHSTAR_LIVE_INVALID_OUTPUT_ISSUE" --repo tcci-timmy/northstar-todo --json number,state,closedAt,labels,url
gh pr view "$NORTHSTAR_LIVE_PARALLEL_PR" --repo tcci-timmy/northstar-todo --json number,state,mergedAt,mergeCommit,headRefName,baseRefName,url
gh pr view "$NORTHSTAR_LIVE_CORRECTION_PR" --repo tcci-timmy/northstar-todo --json number,state,mergedAt,mergeCommit,headRefName,baseRefName,url
gh pr view "$NORTHSTAR_LIVE_RESTART_PR" --repo tcci-timmy/northstar-todo --json number,state,mergedAt,mergeCommit,headRefName,baseRefName,url
```

Expected: the three completion issues are closed with merged PRs, merge SHAs, correct branches, and SQLite lifecycle `completed`; the three failure-safety issues are closed or operator-retained with SQLite lifecycle `quarantined`, exact reason codes, no active descendants, and no PR.

- [ ] **Step 6: Commit**

```bash
git add README.md docs/agent-playbooks/northstar-operator.md docs/manuals/2026-05-30-northstar-manual-runbook.zh-TW.md docs/superpowers/live-pi-managed-agent-loop-coverage.md tests/coverage/requirement-coverage.ts tests/coverage/requirement-coverage.test.ts
git commit -m "docs: publish Pi managed loop operations"
```

## Execution Audit (2026-07-13)

The implementation branch has completed the runtime, Pi adapter, supervisor, renderer, observability, documentation, real-E2E harness, and offline verification work described in Tasks 1-15. Current evidence is:

- `npm test`: `815/815` passed.
- `npm run test:coverage`: passed with all four metrics at or above 85% (`branches=85.01%`).
- `npm run test:coverage:requirements`: `52/52`, `100%` mapped.
- Pi v3 renderer draft validates in memory through both `validateRuntimeConfig` and `validateWorkflow` without writing files.
- `npm run test:e2e:full-live:pi-managed`: consent-gated skip only; no external mutation occurred.

Two external gates remain intentionally open and are not counted as passed:

1. Task 12 consumer migration: `/Users/timmy/apps/northstar-todo` is still Codex/workflow-v2. The renderer-produced Pi/workflow-v3 diff is ready, but writing `.northstar.yaml` and `.northstar/workflows/issue-to-pr-release.yaml` requires the config confirmation gate.
2. Tasks 14-15 live qualification: the consumer repository currently has zero target issues, so the six real GitHub/Pi cases cannot run. The live gate requires six approved issue numbers and immediate mutation confirmation; a skipped gate is not a passing E2E result.

## Final Verification Gate

Do not claim the feature complete until all of the following are freshly verified:

```text
npm test                                      -> zero failures
npm run test:coverage                         -> all four metrics >= 85%
skill:doctor --require-ready                  -> ready true for the real consumer config
real parallel issue                           -> completed with >= 2 overlapping Pi children
real correction issue                         -> verification failure and matching resumed root/child/verifier ids
real restart issue                            -> completed with zero duplicate task/run/PR ids
real cancellation issue                       -> quarantined after real Pi abort; zero active descendants and zero PRs
real timeout issue                            -> real child command timed out, abort settled, exception policy quarantined
real invalid-output issue                     -> real Pi turns exhausted decision retries and quarantined
all three real PRs                            -> MERGED with merge SHA
all six real issues                           -> expected completed/quarantined state with audit history
artifact and history scan                     -> zero raw transcript/log/secret leaks
Codex workflow-v3 attempt                     -> fail-fast capability rejection
```

The implementation branch is ready for review only when the final report includes all six issue URLs, three PR URLs, merge SHAs, Pi root and child session ids, correction evidence, restart evidence, cancellation/timeout/retry-exhaustion evidence, test output counts, coverage percentages, and any unresolved operational risk.
