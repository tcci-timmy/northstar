# Pi-First Managed Agent Engineering Loop Design

## Status

- Date: 2026-07-11
- Status: proposed; design decisions approved in conversation, written specification pending final review
- Target repository: `/Users/timmy/apps/northstar`
- Initial production adapter: Pi
- Deferred adapter: Codex
- Scope: durable multi-subagent software-development and bug-fix automation inside the existing `issue_to_pr_release` workflow family

## Executive Summary

Northstar will evolve from dispatching one opaque worker per workflow stage into a durable managed-agent control plane. Each workflow stage will have a root LLM session that can decompose work into a task DAG, request multiple Pi subagents, run independent tasks in parallel and in the background, evaluate their structured results, request corrections, and recommend stage completion.

Northstar remains the lifecycle authority. It validates root decisions, persists the stage session and agent tree, enforces dependency and completion barriers, controls concurrency and retries, validates schemas and evidence, and alone commits lifecycle transitions. The root LLM owns semantic engineering judgment but cannot directly advance the workflow or bypass deterministic gates. The Pi adapter creates, forks, resumes, observes, and aborts sessions without making workflow decisions.

The selected architecture is a hybrid managed agent tree:

- Workflow YAML declares allowed agent profiles, delegation limits, mandatory outcomes, artifact schemas, and transition policy.
- The root LLM dynamically creates concrete task instances and dependencies from those allowed profiles.
- Northstar validates and executes the root decision through the Pi adapter.
- Every required task and descendant run must reach an accepted terminal state before the next dependent task or workflow stage can start.
- Verification failures resume the original implementation root session and, where appropriate, the original implementation child session.
- Root and verifier sessions are persisted independently so implementation and verification remain contextually separate.

## Context

Northstar is a durable workflow control plane, not a coding agent. Its current software-development workflow has three stages:

```text
implementation -> verification -> release
```

The current host model expresses one root session and one background child per stage. The production software-development worker then creates one SDK session, waits for one final response, parses one artifact, and advances or retries the stage. This is sufficient for a single-agent workflow but cannot reliably represent or recover a root-managed tree of parallel subagents.

The current Pi worker already provides useful foundations:

- persistent root sessions through `SessionManager.create`
- child sessions through `SessionManager.forkFrom`
- opening persisted sessions through `SessionManager.open`
- streamed agent events and telemetry
- prompt, steer, follow-up, and abort operations
- model resolution and skill loading

However, the current Pi worker creates a root session, immediately forks one child, disposes the root before the root performs any cognitive work, and returns only the child's final text. Root planning, multiple children, correction turns, completion barriers, and resumable stage loops are not modeled.

## Problem

The desired software-development loop requires two guarantees that the current architecture does not provide:

1. A stage root must be able to create and supervise multiple subagents, including parallel and background work, and the system must not advance while required descendants remain incomplete.
2. The root LLM must evaluate subagent results and its own proposed stage artifact. When schema, evidence, or semantic checks fail, the same root must request corrections and reassess before the workflow can advance.

The current architecture has the following gaps:

- `ChildRun` is a flat record without parent, task, dependency, decision round, or acceptance state.
- `HostAdapter` starts one root and one child but does not expose a durable stage-session tree.
- Workflow roles cannot declare delegation policies or child agent profiles.
- One accepted child artifact can advance a stage without an all-required-descendants barrier.
- Artifact validation proves shape and selected field relationships, not root semantic review.
- Verification feedback returns to the implementation stage through a new dispatch rather than explicitly resuming the original implementation root.
- Root-session liveness is conflated with a live host process even though a durable Pi session may be idle and resumable.
- Issue-level development capacity does not control per-root subagent capacity.
- Multiple writing subagents do not have a durable write-scope or workspace-collision policy.

## Goals

1. Support one durable root LLM session per workflow stage and issue.
2. Allow each stage root to create multiple bounded subagent tasks.
3. Support parallel and background child execution through Pi.
4. Persist root sessions, task DAGs, child sessions, decisions, results, assessments, corrections, and telemetry.
5. Enforce dependency barriers between tasks and a completion barrier between workflow stages.
6. Require deterministic schema and evidence checks plus root semantic assessment before stage completion.
7. Resume original implementation and verification roots across correction rounds.
8. Resume original child sessions when a correction belongs to the same task and owner.
9. Recover after runtime restart without duplicate task or child creation.
10. Preserve independent verification and release stages.
11. Keep the fixed Northstar lifecycle set and existing two-table persistence model.
12. Keep git operations agent-owned while making declared workspace and write-scope conflicts enforceable.
13. Implement and validate the design with Pi before adding Codex support.

## Non-Goals

- This design does not implement Codex managed-agent support in the first delivery.
- It does not allow arbitrary recursive agent spawning without Northstar policy validation.
- It does not let an LLM directly mutate lifecycle state, the control-plane database, capacity, retry budgets, or release policy.
- It does not treat raw agent transcripts as durable workflow artifacts.
- It does not add lifecycle states or runtime database tables.
- It does not require every issue to use the same fixed task list.
- It does not require all subagents to use the same model or tools.
- It does not make root self-assessment the sole source of truth.
- It does not move git, PR, merge, or release ownership back into Northstar.

## Considered Approaches

### Prompt-only hidden subagents

The stage prompt could instruct a worker to use Pi's subagent extension internally and return one final artifact. This has low implementation cost but hides task identity, child liveness, retries, cancellation, evidence, and recovery from Northstar. A daemon restart cannot reliably distinguish incomplete work from lost work. This approach is rejected.

### Fully static workflow DAG

Workflow YAML could list every child task and dependency in advance. This is deterministic and easy to inspect, but software-development tasks vary by issue. A bug fix, UI feature, documentation change, and release conflict need different decompositions. A fixed DAG either becomes too shallow or grows into a large conditional workflow language. This approach is rejected as the primary model.

### Hybrid managed agent tree

Workflow YAML declares an allowlisted capability envelope and mandatory outcomes. The stage root dynamically proposes task instances inside that envelope. Northstar validates the task DAG and turns accepted decisions into durable Pi effects. This preserves root adaptability while keeping scheduling, cost, security, recovery, and lifecycle deterministic. This is the selected approach.

## Core Architecture Decision

The system has three distinct responsibilities:

```text
Northstar workflow: what is allowed, when work may run, and when state may advance
Root session LLM: how the stage should be decomposed, evaluated, and corrected
Pi adapter: how sessions are created, forked, resumed, observed, and aborted
```

### Responsibility Matrix

| Responsibility | Northstar workflow | Root session LLM | Pi adapter |
| --- | --- | --- | --- |
| Issue intake and dependency order | Owns | Reads | None |
| Stage order and lifecycle state | Owns and persists | Cannot modify | None |
| Acceptance criteria | Supplies and locks | Interprets and assesses | None |
| Concrete task decomposition | Validates | Owns | None |
| Agent profile selection | Validates allowlist | Selects profile | Applies profile |
| Spawn decision | Authorizes and records | Requests | Executes |
| Parallelism and capacity | Enforces | Proposes DAG | Runs sessions |
| Child lifecycle truth | Owns and persists | Reads observations | Reports observations |
| Output schema validation | Owns | Cannot override | Produces structured output |
| Semantic engineering judgment | Checks required fields and evidence references | Owns | None |
| Correction plan | Enforces target and budget | Owns | Resumes or creates child |
| Stage completion | Commits only after all gates | Recommends pass | None |
| Crash recovery | Owns | Continues from restored packet | Reopens sessions |
| Timeout and cancellation | Owns policy | Cannot override | Aborts execution |
| Release authorization | Owns | Recommends readiness | Executes release session |

The root LLM has cognitive authority but not lifecycle authority. A root `pass` decision means the root accepts its own assessment and candidate stage artifact as complete. It does not necessarily mean the workflow advances: Northstar still validates all barriers, and the candidate stage artifact status determines whether policy advances, retries, returns, blocks, or quarantines the issue.

## Deep Module and Seams

Introduce a deep module named `ManagedStageSupervisor`. It hides task planning validation, agent-tree persistence, Pi effect coordination, completion barriers, correction rounds, session reuse, and recovery behind a small interface.

Conceptual interface:

```ts
interface ManagedStageSupervisor {
  openStage(input: OpenManagedStageInput): Promise<ManagedStageObservation>;
  submitRootDecision(input: SubmitRootDecisionInput): Promise<ManagedStageObservation>;
  ingestAgentObservation(input: IngestAgentObservationInput): Promise<ManagedStageObservation>;
  resumeStage(input: ResumeManagedStageInput): Promise<ManagedStageObservation>;
  cancelStage(input: CancelManagedStageInput): Promise<ManagedStageObservation>;
}
```

Callers and tests cross this interface. Pi-specific session files, process handles, event subscriptions, prompt delivery, and abort behavior remain inside the Pi adapter at an internal seam.

The host execution seam extends Northstar's existing real multi-host seam. Workflow version 3.0 is qualified first by the production `PiManagedAgentAdapter`; the existing Codex and OpenCode paths continue serving workflow version 2.0, and Codex will later satisfy the managed interface without changing workflow semantics. No test-double adapter is used as acceptance evidence for the managed-agent workflow.

## Stage and Session Model

Each issue may retain one root session per workflow stage. Only the current active stage owns the issue owner lease. A persisted session can be suspended and resumable without a live host process.

Implementation and verification roots are intentionally independent:

```text
implementation_root
  - issue interpretation
  - task DAG and subagent ownership
  - implementation assessment
  - correction decisions

verification_root
  - independent requirements review
  - code and risk review
  - functional and regression verification
  - verification findings
```

The release root remains separate and uses the same managed-root capability when delegation is useful.

### Stage Session Status

Stage-session status is runtime context, not a new lifecycle state:

```text
planned
running_root_turn
waiting_children
assessing
suspended
completed
blocked
failed
lost
```

### Host Session and Execution Status

Host session durability and process execution are distinct:

```text
session_status:
  resumable | missing | corrupt | unknown

execution_status:
  idle | queued | running | cancelling | terminated | unknown
```

An idle but resumable Pi root is healthy. `readRootStatus=missing` must no longer be inferred merely because no process is currently running.

## Runtime Data Model

No new database tables are added. Current state remains in `issues.runtime_context_json`; all decisions and transitions are appended as compact facts in `issue_history.payload_json`.

Conceptual runtime context:

```json
{
  "stage_sessions": {
    "implementation": {
      "stage_session_id": "stage:github:123:implementation:1",
      "root_session_id": "pi-impl-root",
      "root_session_file": "/sessions/pi-impl-root.jsonl",
      "status": "suspended",
      "decision_round": 3,
      "correction_round": 1,
      "task_ids": ["diagnose", "implement", "regression-test"],
      "last_assessment_id": "assessment:impl:2"
    },
    "verification": {
      "stage_session_id": "stage:github:123:verification:1",
      "root_session_id": "pi-verify-root",
      "root_session_file": "/sessions/pi-verify-root.jsonl",
      "status": "suspended",
      "decision_round": 1,
      "verification_round": 1,
      "task_ids": ["requirements-review", "test-verification"]
    }
  },
  "managed_tasks": {
    "diagnose": {
      "stage": "implementation",
      "profile": "scout",
      "status": "accepted",
      "required": true,
      "depends_on": [],
      "write_scope": []
    },
    "implement": {
      "stage": "implementation",
      "profile": "implementer",
      "status": "accepted",
      "required": true,
      "depends_on": ["diagnose"],
      "write_scope": ["src/todo.ts", "tests/todo.test.ts"]
    }
  },
  "agent_runs": {
    "run:implement:1": {
      "task_id": "implement",
      "parent_run_id": "pi-impl-root",
      "session_id": "pi-impl-child",
      "session_file": "/sessions/pi-impl-child.jsonl",
      "attempt": 1,
      "status": "succeeded",
      "result_artifact_id": "task-result:implement:1"
    }
  }
}
```

### Managed Task

A task records:

- stable task id scoped to the stage session
- title and bounded objective
- selected agent profile
- required or optional classification
- dependency task ids
- declared read and write scopes
- workspace mode and optional agent-owned workspace path
- expected result schema
- attempt and correction budgets
- per-task timeout bounded by the root role and runtime timeout policy
- current status
- accepted result artifact id

Task status is runtime context, not lifecycle state:

```text
planned -> ready -> queued -> running -> result_received -> accepted
                                              |-> rejected -> ready
                                              |-> blocked
                                              |-> failed
```

### Agent Run

An agent run records:

- stable run id and idempotency key
- parent root or parent run id
- task id and profile
- Pi session id and persisted session file
- execution status and timestamps
- heartbeat or last observation
- attempt and correction round
- telemetry and capability report
- result artifact reference
- terminal reason

The data model supports a tree through `parent_run_id`, but policy defaults `max_depth` to 1. Recursive delegation beyond one child level is rejected in the first production version.

## Root Decision Contract

Every root turn terminates with exactly one structured `root_decision` artifact. The root may return four decision kinds:

```text
delegate
correct
pass
blocked
```

Common envelope:

```json
{
  "schema_version": "1.0",
  "artifact_kind": "root_decision",
  "decision_id": "decision:impl:3",
  "issue_number": 123,
  "stage": "implementation",
  "stage_session_id": "stage:github:123:implementation:1",
  "decision_round": 3,
  "kind": "delegate",
  "observed_at": "2026-07-11T10:00:00.000Z"
}
```

### Delegate Decision

```json
{
  "kind": "delegate",
  "tasks": [
    {
      "task_id": "diagnose",
      "title": "Reproduce and locate the duplicate todo defect",
      "profile": "scout",
      "required": true,
      "depends_on": [],
      "read_scope": ["src", "tests"],
      "write_scope": [],
      "timeout_seconds": 300,
      "expected_result": "task_result"
    },
    {
      "task_id": "test-plan",
      "title": "Design a regression test for duplicate empty input",
      "profile": "tester",
      "required": true,
      "depends_on": [],
      "read_scope": ["tests"],
      "write_scope": [],
      "timeout_seconds": 300,
      "expected_result": "task_result"
    }
  ]
}
```

Northstar rejects duplicate ids, dependency cycles, unknown profiles, excess task count, excess depth, non-positive or over-limit task timeouts, invalid scopes, and parallel write conflicts.

### Correct Decision

```json
{
  "kind": "correct",
  "assessment_id": "assessment:impl:2",
  "actions": [
    {
      "task_id": "implement",
      "target_run_id": "run:implement:1",
      "mode": "resume",
      "reason": "Verifier reproduced duplicate creation for empty input",
      "required_corrections": [
        "Add an empty-input guard",
        "Add and pass the regression test"
      ],
      "evidence_refs": ["verify:test:42", "verify:finding:17"]
    }
  ]
}
```

Northstar validates that the target belongs to the issue and stage, the task is correctable, `resume` references a resumable session, evidence references exist, and the correction budget remains.

### Pass Decision

```json
{
  "kind": "pass",
  "assessment": {
    "assessment_id": "assessment:impl:3",
    "requirements": [
      {
        "id": "AC-1",
        "status": "pass",
        "evidence_refs": ["task-result:implement:2", "test:npm-test:9"]
      }
    ],
    "task_results_reviewed": ["diagnose", "test-plan", "implement", "regression-test"],
    "unresolved_defects": [],
    "risk_summary": "Input guard is localized and covered by regression tests",
    "recommendation": "advance"
  },
  "stage_artifact": {
    "artifact_kind": "implementation_result",
    "status": "ready_for_verification",
    "summary": "Implementation and regression evidence are complete",
    "evidence_refs": ["task-result:implement:2", "test:npm-test:9"]
  }
}
```

A root pass is rejected if the candidate `stage_artifact` is missing or invalid, required task results are absent, evidence references are invalid, deterministic evidence gates fail, or descendants remain non-terminal. An `advance` recommendation additionally requires `unresolved_defects` to be empty.

`pass` describes completion of the root's evaluation loop, not a hard-coded lifecycle transition. For example, a verification root may submit a valid pass decision whose candidate `verification_result` has `status=failed_retryable`, `failure_owner=implementation`, and actionable feedback. Northstar accepts the root assessment, then routes the issue back to implementation according to workflow policy instead of advancing to release.

### Blocked Decision

A blocked decision includes a bounded reason, evidence references, recommended operator action, and whether the root considers the condition retryable. Northstar policy decides retry, exception, quarantine, or operator approval.

## Child Task Result Contract

Every child turn terminates with one structured `task_result` artifact:

```json
{
  "schema_version": "1.0",
  "artifact_kind": "task_result",
  "issue_number": 123,
  "stage": "implementation",
  "stage_session_id": "stage:github:123:implementation:1",
  "task_id": "implement",
  "run_id": "run:implement:1",
  "profile": "implementer",
  "status": "succeeded",
  "summary": "Added empty-input guard and regression test",
  "changed_files": ["src/todo.ts", "tests/todo.test.ts"],
  "commands_run": [
    {
      "command": "npm test",
      "status": "passed",
      "evidence_ref": "test:npm-test:9"
    }
  ],
  "evidence_refs": ["git:diff:21", "test:npm-test:9"],
  "observed_at": "2026-07-11T10:05:00.000Z"
}
```

Child results are normalized and validated before they are shown to the root. Raw transcripts, full logs, terminal dumps, secrets, and unbounded tool traces are rejected.

## Workflow YAML Model

Workflow YAML defines profiles and invariants, not a fixed list of task instances.

New top-level workflow fields:

- `agent_profiles`: reusable child profiles
- `required_host_capabilities`: capabilities required by the workflow

New role fields:

- `run_mode: managed_root`
- `delegation`: allowed profiles and limits
- `session_policy`: resume and context policy
- `decision_artifact`: expected root decision schema

Conceptual software-development workflow:

```yaml
workflow:
  id: issue_to_pr_release
  version: "3.0"
  domain: software_development

  required_host_capabilities:
    - durable_session
    - fork_child
    - resume_session
    - abort_run
    - structured_decision
    - parallel_children

  agent_profiles:
    scout:
      model: anthropic/claude-haiku
      tools: [read, grep, find, ls]
      workspace_mode: read_only

    implementer:
      model: anthropic/claude-sonnet
      tools: [read, edit, bash]
      workspace_mode: isolated_worktree

    tester:
      model: anthropic/claude-sonnet
      tools: [read, bash]
      workspace_mode: read_only

    reviewer:
      model: anthropic/claude-sonnet
      tools: [read, grep, bash]
      workspace_mode: read_only

    release_operator:
      model: anthropic/claude-sonnet
      tools: [read, bash]
      workspace_mode: release_root

  roles:
    implementation_root:
      run_mode: managed_root
      agent: engineering_root
      model: anthropic/claude-sonnet
      load_skills:
        - northstar-implementation-artifact-guard
      decision_artifact: root_decision
      artifact: implementation_result
      timeout_seconds: 1800
      delegation:
        strategy: root_planned
        allowed_profiles: [scout, implementer, tester]
        max_tasks: 8
        max_parallel: 4
        max_depth: 1
        max_correction_rounds: 3
        required_outcomes:
          - implementation_complete
          - tests_passed
          - root_assessment_passed
      session_policy:
        resume: preferred
        compact_before_replace: true

    verification_root:
      run_mode: managed_root
      agent: verification_root
      model: anthropic/claude-sonnet
      load_skills:
        - northstar-verification-artifact-guard
      decision_artifact: root_decision
      artifact: verification_result
      timeout_seconds: 1800
      delegation:
        strategy: root_planned
        allowed_profiles: [reviewer, tester]
        max_tasks: 6
        max_parallel: 3
        max_depth: 1
        max_correction_rounds: 2
        required_outcomes:
          - requirements_review_passed
          - code_review_passed
          - regression_tests_passed
      session_policy:
        resume: preferred
        compact_before_replace: true

    release_root:
      run_mode: managed_root
      agent: release_root
      model: anthropic/claude-sonnet
      load_skills:
        - northstar-release-artifact-guard
      decision_artifact: root_decision
      artifact: release_result
      timeout_seconds: 1800
      delegation:
        strategy: root_planned
        allowed_profiles: [reviewer, release_operator]
        max_tasks: 4
        max_parallel: 2
        max_depth: 1
        max_correction_rounds: 2
        required_outcomes:
          - release_preflight_passed
          - release_completed
          - cleanup_confirmed

  stages:
    implementation:
      lifecycle_state: running
      role: implementation_root
      on_success: verification

    verification:
      lifecycle_state: verifying
      role: verification_root
      on_pass: verified

    release:
      lifecycle_state: releasing
      role: release_root
      on_success: completed
```

The model names are examples of qualified Pi model references. Consumer configuration and role overrides may select other available Pi models while preserving the profile's tool and workspace policy.

### Dynamic Task Instances

The root chooses concrete tasks at runtime. A typical bug-fix DAG may be:

```text
diagnose ---------> implement ---------> regression-test
test-plan --------/
```

`diagnose` and `test-plan` may run in parallel. `implement` waits for both if it depends on both. `regression-test` cannot run until implementation is accepted. The next workflow stage cannot start until all required tasks are accepted and the root pass is accepted.

Workflow packages may later add optional task presets for common flows, but presets remain suggestions or constrained templates. They do not replace root-planned task instances.

## Pi Managed Agent Adapter

Pi is the only production adapter required for the first version.

Conceptual interface:

```ts
interface ManagedAgentHostAdapter {
  createRoot(input: CreateRootInput): Promise<HostSessionHandle>;
  runRootTurn(input: RunRootTurnInput): Promise<RootDecisionObservation>;
  forkChildren(input: ForkChildrenInput): Promise<HostChildHandle[]>;
  runChildTurn(input: RunChildTurnInput): Promise<TaskResultObservation>;
  resumeSession(input: ResumeSessionInput): Promise<HostTurnObservation>;
  inspectTree(input: InspectTreeInput): Promise<HostTreeObservation>;
  abortTree(input: AbortTreeInput): Promise<HostTreeObservation>;
}
```

The Pi implementation uses:

- `SessionManager.create` for a new stage root
- `SessionManager.forkFrom` for child task sessions
- `SessionManager.open` for root and child correction turns
- `AgentSession.subscribe` for progress, terminal state, usage, and errors
- `AgentSession.prompt` for normal turns
- `AgentSession.steer` or `followUp` only when policy intentionally modifies an active turn
- `AgentSession.abort` for timeout and cancellation
- `AgentSession.dispose` to release in-memory resources while preserving session files

The root AgentSession object does not need to stay alive while children run. After a structured root decision is persisted, the adapter may dispose the in-memory object. The root session file remains the durable resume pointer. Northstar later opens the same session file and sends normalized child results or verification feedback.

### Structured Output

Pi root and child sessions receive terminating structured-output tools with TypeBox schemas:

- `northstar_stage_decision` returns `root_decision`
- `northstar_task_result` returns `task_result`

The final tool call terminates the turn and provides structured details to the adapter. Text-only fallback output is not accepted for managed workflow version 3.0.

### Pi Subagent Extension

Pi's example subagent extension demonstrates bounded parallel execution, streamed output, usage accounting, and abort propagation. It launches independent Pi subprocesses with `--no-session`, so it is not used as Northstar lifecycle truth. Its concurrency and cleanup patterns may be reused internally, but production managed children use persisted SDK sessions and Northstar-owned ids.

## End-to-End Data Flow

### Implementation Happy Path

```text
1. Scheduler selects a ready issue within issue capacity.
2. Northstar acquires the implementation owner lease.
3. ManagedStageSupervisor creates or resumes the implementation root.
4. Root receives the issue, acceptance criteria, policies, profiles, and recent evidence.
5. Root submits a delegate decision.
6. Northstar validates the task DAG and persists task_planned facts.
7. Pi forks all dependency-ready child sessions within capacity.
8. Child events are streamed and compact observations are persisted.
9. Child structured results are validated and marked accepted or rejected.
10. Northstar waits until all currently required tasks reach terminal accepted state.
11. Northstar resumes the implementation root with normalized results and gate findings.
12. Root submits correct, delegate, pass, or blocked.
13. Correct and delegate repeat the managed loop.
14. Pass enters the deterministic completion barrier.
15. Northstar accepts the implementation artifact and moves to verification only if every gate passes.
```

### Verification Failure and Implementation Correction

```text
implementation root passes
  -> implementation root becomes suspended/resumable
  -> verification root and verifier children run independently
  -> verification root submits pass with verification_result=failed_retryable
  -> candidate artifact declares failure_owner=implementation and actionable feedback
  -> Northstar persists compact verification feedback
  -> verification root becomes suspended/resumable
  -> workflow returns to implementation
  -> Northstar resumes the original implementation root session
  -> implementation root reviews verifier evidence
  -> root resumes the original responsible child or creates a replacement
  -> correction and regression tests complete
  -> implementation root reassesses and passes
  -> Northstar resumes the original verification root session
  -> verifier repeats verification against prior findings and current evidence
```

Only the current stage root owns the active owner lease. Suspended implementation and verification sessions remain resumable without active ownership.

The existing verification exception policy gains an explicit session policy:

```yaml
action:
  type: return_to_stage
  target_stage: implementation
  session: resume
  carry_forward:
    - feedback_for_implementation
```

If the original session is missing, corrupt, incompatible, or over its context policy, Northstar records the reason and creates a replacement session from a compact handoff packet.

## Completion Barriers

### Task Dependency Barrier

A task may enter `ready` only when every `depends_on` task is `accepted`. Failed, rejected, blocked, lost, or cancelled dependencies block the task until policy resolves them.

### Root Assessment Barrier

The root may submit pass only after it has received normalized results for all required tasks. Northstar rejects pass when the root omits required task ids, requirement assessments, evidence references, risk summary, or unresolved-defect disclosure.

### Stage Completion Barrier

A stage can advance only when all conditions are true:

```text
all required tasks are accepted
AND all required descendant runs are terminal
AND no descendant is queued, running, or cancelling
AND no unresolved dependency or write-scope conflict exists
AND all task and stage artifacts pass schema validation
AND all evidence references resolve to accepted compact evidence
AND deterministic domain gates pass
AND root assessment recommendation is advance for a successful transition
AND unresolved_defects is empty
AND correction and retry policy permits completion
```

The barrier is evaluated by the state machine or a pure policy function called by it. A foreground promise return is never lifecycle truth. A root pass carrying a retryable, blocked, or terminal candidate stage artifact uses the same barrier for result completeness but follows the artifact's workflow transition instead of the successful `advance` condition.

## Validation Model

Validation is layered:

1. Pi terminating-tool schema validates the immediate structured call.
2. Northstar validates identity, issue, stage, session, task, profile, and decision round.
3. Artifact schema validation checks required fields, status, size, and secret policy.
4. Evidence validation checks references, commands, workspace binding, branch/head relationships, and required test/browser evidence.
5. Root semantic assessment checks acceptance criteria, integration quality, unresolved defects, and risk.
6. Independent verification checks requirements, code, tests, functional behavior, and browser behavior when required.
7. Release validation checks the release artifact and required cleanup evidence.

No single layer may bypass another. In particular, root pass cannot override a schema or evidence failure, and schema validity cannot replace semantic review.

## Workspace and Parallel Write Safety

Git remains agent-owned. Northstar does not create branches, commit, push, create PRs, merge, or resolve conflicts. Managed task decisions nevertheless declare workspace mode and read/write scopes so Northstar can prevent obviously unsafe concurrency.

Rules:

- Read-only tasks may share the issue worktree or stage root.
- Two tasks with overlapping write scopes cannot run concurrently in the same workspace.
- Parallel writing tasks require unique agent-owned task worktrees or branches.
- The implementation root is responsible for creating or directing task worktree creation, integrating child changes, resolving conflicts, and producing final git evidence.
- A child may not write outside its declared scope without a new root decision.
- Northstar validates path containment, uniqueness, declared scope overlap, and reported workspace evidence but does not perform git operations.
- The final implementation assessment must run full integration tests after child changes are integrated.

The default first-version policy favors parallel read, diagnosis, planning, review, and test analysis. Parallel writing is permitted only with explicit isolated workspace declarations.

## Session Reuse and Token Policy

Resume is preferred, not unconditional.

Benefits of resuming the original root or child:

- avoids re-sending the full issue, task decomposition, decisions, and prior findings
- preserves ownership and correction intent
- may benefit from provider prompt caching
- reduces repeated codebase exploration
- allows the verifier to recheck its original findings consistently

Persisted history can also make a long session more expensive. Pi may still send significant conversation context to the model, and token accounting may include cached input. Northstar therefore applies a three-level policy:

```text
1. Resume when the session is healthy and within context policy.
2. Compact or branch-with-summary before resume when context is large.
3. Replace only when the session is missing, corrupt, incompatible, poisoned, or over context policy.
```

Replacement sessions receive a compact handoff packet containing:

- issue and stage identity
- locked acceptance criteria
- accepted task-result summaries
- current git/workspace evidence
- unresolved defects
- verification feedback
- prior decisions and correction count
- valid evidence references

Raw transcripts are never included in handoff packets.

## Failure, Retry, and Recovery

### Child Failure

- Retryable child failure returns the task to ready if task and stage budgets remain.
- Root chooses resume, replacement, or revised task decomposition.
- Terminal child failure produces a root assessment turn unless policy requires immediate exception.
- Optional child failure does not block the stage unless the root or required outcome depends on it.

### Root Failure

- A failed root turn is retried against the same persisted root session when resumable.
- Invalid root decision is returned to the same root with compact schema findings.
- Repeated invalid decisions consume a bounded decision retry budget.
- Exhaustion raises a structured exception and follows workflow exception policy.

### Timeout and Cancellation

- Northstar records cancel intent before external abort effects.
- Pi abort propagates to every active descendant in the stage tree.
- Northstar waits for terminal observations or marks unconfirmed descendants lost after policy timeout.
- A stage cannot advance while any descendant remains queued, running, or cancelling.
- Cancellation and timeout effects are idempotent by stage session and run id.

### Runtime Restart

On restart, Northstar reconstructs the managed stage from the snapshot and history:

1. Inspect persisted Pi session files and recorded execution handles.
2. Reconcile each run as idle/resumable, running, terminal, missing, corrupt, or unknown.
3. Reuse idempotency keys so accepted spawn effects are not repeated.
4. Resume root assessment if all required results are present.
5. Resume or retry incomplete tasks according to policy.
6. Raise exception only when deterministic reconciliation cannot produce a safe next action.

### Verification Failure

Implementation-owned failure resumes the original implementation root. Release-owned failure routes to the release root. Verification remains independently persisted and is resumed after correction. A new root is a fallback, not the default.

### Session Replacement

Session replacement is allowed only with a recorded reason:

```text
missing_session_file
corrupt_session_file
model_incompatible
context_policy_exceeded
repeated_invalid_decision
operator_requested_replacement
```

Replacement increments session generation and preserves the prior session reference for audit.

## Event Vocabulary

New canonical history events:

- `stage_root_created`
- `stage_root_resumed`
- `stage_root_suspended`
- `stage_root_replaced`
- `root_decision_requested`
- `root_decision_received`
- `root_decision_rejected`
- `task_planned`
- `task_ready`
- `task_blocked_by_dependency`
- `child_spawn_requested`
- `child_spawned`
- `child_run_observed`
- `child_result_received`
- `child_result_rejected`
- `child_result_accepted`
- `root_assessment_requested`
- `root_assessment_accepted`
- `root_assessment_rejected`
- `correction_requested`
- `correction_dispatched`
- `stage_barrier_waiting`
- `stage_barrier_passed`
- `stage_tree_cancel_requested`
- `stage_tree_cancelled`
- `stage_tree_reconciled`

Events contain bounded summaries and stable references. They do not contain raw prompts, transcripts, logs, secrets, or full model responses.

## Capacity and Scheduling

Capacity has three levels:

```text
issue capacity          existing development_capacity and release_capacity
stage-root capacity     maximum active managed roots
child capacity          maximum active children globally and per root
```

Workflow role policy defines `max_tasks` and `max_parallel` for one root. Runtime configuration defines project-wide child capacity. The effective limit is the minimum of workflow, runtime, and host limits.

Tasks are scheduled in dependency order, then by root priority and task creation order. One slow child blocks only dependent tasks and the owning stage barrier. It does not prevent unrelated issues from using remaining global capacity.

## Security and Policy

- Root decisions may select only workflow-allowed profiles.
- Profiles define allowed models, tools, workspace modes, and skills.
- Root decisions cannot inject arbitrary models, tools, MCP servers, or environment variables.
- Project-local Pi agent definitions are disabled by default unless the consumer repo is explicitly trusted.
- Every write-capable task declares a write scope and isolated-workspace policy.
- Secrets are never stored in YAML, prompts, task results, history, or session summaries.
- Raw transcripts and large logs are rejected from artifacts and history.
- Root and child outputs are size bounded.
- Unknown structured actions are rejected and recorded.
- Root pass cannot bypass release or operator approval policy.
- Medium- and high-risk recovery actions retain existing operator gates.

## Observability

`inspect` and the operator dashboard should show:

- active and suspended stage roots
- root session generation and resumability
- current root decision round and correction round
- task DAG with dependency and acceptance status
- active, completed, failed, lost, and cancelled child runs
- selected profiles and capability reports
- stage barrier blockers
- root assessment status
- verification feedback routing
- session replacement reasons
- per-run and per-stage duration, token usage, cache usage, cost, and errors
- next deterministic action

The dashboard must distinguish:

```text
workflow lifecycle
stage-session status
task status
host session status
host execution status
projection status
```

These states must not be collapsed into a single ambiguous status.

## Configuration

New runtime configuration fields:

```yaml
runtime:
  host_adapter: pi
  managed_agents:
    enabled: true
    max_active_roots: 2
    max_active_children: 8
    default_max_parallel_per_root: 4
    default_max_tasks_per_root: 8
    default_max_subagent_depth: 1
    default_max_correction_rounds: 3
    decision_retry_attempts: 2
    resume_policy: preferred
    compact_before_replace: true
```

The values shown above are the version 3.0 defaults. Consumers may override them within schema-defined upper bounds. Schema validation must require positive bounded integers and reject workflow limits above runtime maxima.

Consumer setup and doctor must verify:

- Pi package availability
- Pi credentials and selected models
- persistent session directory readability and writability
- required managed-agent host capabilities
- workflow profile and delegation schema
- project-wide and role-level capacity consistency
- availability of structured decision and task-result tools

## Host Capability Model

New capabilities:

```text
durable_session
fork_child
resume_session
abort_run
structured_decision
parallel_children
session_inspection
context_compaction
```

Workflow version 3.0 requires the first six. `session_inspection` and `context_compaction` may initially be partial capabilities with deterministic fallback behavior.

Pi is the only production adapter that must satisfy the required capabilities in the first delivery. Codex managed-agent execution remains disabled until its adapter satisfies the same seam and contract tests. Doctor must fail fast when a workflow requiring managed-agent capabilities selects an adapter that does not provide them.

## Backward Compatibility and Migration

- Workflow version 2.0 continues using the existing one-child execution path.
- Workflow version 3.0 uses `managed_root` and the managed-stage supervisor.
- Existing lifecycle states remain unchanged.
- Existing issue and history tables remain unchanged.
- Existing artifact kinds remain valid; `root_decision` and `task_result` are additional internal artifacts.
- Existing `current_session_id` continues to point to the currently active root for operator compatibility.
- `stage_sessions` becomes the durable source for current and suspended roots.
- Existing `child_runs` may be migrated or normalized into `agent_runs` when touched; a one-time database migration is not required.
- Existing Codex and OpenCode version 2.0 workflows continue operating while Pi version 3.0 is developed.

## Baseline Prerequisite

As observed on 2026-07-11, `npm test` reported 691 tests, 689 passing and 2 failing. Both failures were planning-command tests rejected by `NORTHSTAR_SPEC_PLAN_SECRET_LEAK_DETECTED`.

The managed-agent implementation must not use a failing baseline as regression truth. The two existing failures must be diagnosed and fixed before implementation milestones claim a green baseline.

## Testing Strategy

The `ManagedStageSupervisor` interface is the primary focused-test surface. Pure policy and state-transition tests call production functions directly with explicit values and a real temporary SQLite store. Managed-agent acceptance is proven only through the production Pi adapter, production CLI, real Pi model sessions, real GitHub issues and pull requests, real git branches and worktrees, persisted Pi session files, and the real control-plane SQLite database.

No managed-agent requirement may be declared complete from fake, mock, smoke, fixture, or seeded-intake coverage. Existing unrelated legacy tests may remain, but they do not count toward workflow version 3.0 acceptance.

### Workflow Validation Tests

- accepts valid `agent_profiles`, `managed_root`, delegation, and session policy
- rejects unknown profiles and capabilities
- rejects non-positive or excessive limits
- rejects required outcomes unsupported by a role
- rejects managed workflows on adapters missing required capabilities
- preserves workflow version 2.0 compatibility

### State-Machine and Supervisor Tests

- root decision creates a valid task DAG
- cycle and unknown dependency are rejected
- dependency barrier prevents early task dispatch
- stage barrier prevents early lifecycle transition
- invalid root pass is returned for correction
- accepted root pass with a successful candidate stage artifact advances only after all deterministic gates
- one slow required child keeps the stage waiting
- optional child failure follows declared policy
- correction resumes the correct task and session
- cancellation cascades and prevents advancement

### Pi Adapter Contract Tests

- creates a persistent root session
- runs a structured root decision turn before child creation
- forks multiple children from the root session
- executes children concurrently within the configured limit
- captures streamed progress, telemetry, final structured result, and errors
- disposes in-memory sessions without losing resumability
- opens the original root for assessment
- opens the original child for correction
- aborts all active descendants on cancellation
- reports missing and corrupt session files distinctly

### Integration Tests

- implementation root delegates diagnosis and test planning in parallel
- implementation and regression-test dependencies run sequentially
- root rejects a schema-valid but semantically incomplete result
- schema rejection produces a correction turn in the same root
- verification failure resumes the original implementation root id
- implementation root resumes the original responsible child id
- corrected implementation resumes the original verification root id
- runtime restart does not duplicate task or child creation
- parallel write-scope collision is rejected before dispatch
- isolated write tasks integrate and pass full tests

### End-to-End Pi Tests

Every case below runs through the production CLI and production Pi adapter against approved real GitHub issues, real Pi model sessions, real git branches/worktrees, persisted Pi session files, and the real SQLite control plane. A case fails unless the target runtime event is observed from the real execution; direct event injection and local prepopulation do not qualify.

- real issue happy path reaches completed
- real bug-fix issue fails verification, corrects, reverifies, and completes
- daemon restart during parallel children recovers without duplicate work
- child timeout aborts the tree and follows exception policy
- invalid structured output exhausts bounded retries and quarantines safely
- token and cost telemetry are recorded without raw transcript leakage

## Quantitative Acceptance Criteria

1. One Pi root can dispatch at least three child tasks with at least two observed concurrently.
2. A workflow stage never advances while a required task or descendant is non-terminal or unaccepted.
3. Dependency-blocked tasks are never dispatched early.
4. Invalid root or child schemas trigger bounded correction or retry, not lifecycle advancement.
5. Root pass includes requirement-level evidence references and an explicit unresolved-defect list; a successful `advance` recommendation requires that list to be empty.
6. Verification failure owned by implementation resumes the original implementation root session id by default.
7. Same-owner correction resumes the original child session id by default.
8. Reverification resumes the original verification root session id by default.
9. Runtime restart does not create duplicate task ids, child runs, branches, commits, or PRs.
10. Cancellation leaves no active descendant after one complete reconcile/abort cycle or records each unconfirmed descendant as lost.
11. Parallel write scopes cannot overlap unless tasks use distinct declared isolated workspaces and an explicit integration plan.
12. Raw transcripts, full logs, and secret-shaped values are absent from artifacts and history.
13. Pi capability and session-resume contract tests pass on the supported Pi package version.
14. The full offline test suite is green before the feature is considered complete.
15. Codex cannot run workflow version 3.0 until it passes the managed-agent host contract suite.

## Delivery Sequence

### Milestone 0: Restore baseline

- diagnose and fix the two planning secret-scan test failures
- record a green offline baseline

### Milestone 1: Contracts and workflow schema

- add profile, delegation, session-policy, capability, root-decision, and task-result types
- add YAML validation with direct-value invalid cases
- preserve version 2.0 behavior

### Milestone 2: Runtime agent tree and barriers

- add stage sessions, managed tasks, agent runs, decisions, assessments, and events
- implement pure dependency and stage barrier policy
- implement direct pure-policy and real SQLite transition tests

### Milestone 3: Pi managed adapter

- create and resume root sessions
- fork parallel child sessions
- add structured terminating tools
- stream observations and telemetry
- implement abort and inspection

### Milestone 4: Root assessment and correction loop

- normalize child results
- resume root for assessment
- route schema and evidence findings
- resume child sessions for correction
- enforce correction budgets

### Milestone 5: Verification return loop

- suspend implementation root during verification
- persist independent verification root
- route feedback to the original implementation root
- resume original verifier after correction

### Milestone 6: Workspace safety and integration

- validate read/write scopes and isolated workspace declarations
- block unsafe parallel writes
- require full integration evidence before implementation pass

### Milestone 7: Recovery and observability

- recover after restart without duplicate spawn
- display root, task, child, barrier, session, and telemetry state
- add cancellation, lost-session, replacement, and quarantine flows

### Milestone 8: Live Pi qualification

- run real happy-path, bug-fix correction, restart, cancellation, timeout, and malformed-output E2E gates
- publish completion metrics and unresolved risks

### Deferred Milestone: Codex adapter

- implement the managed-agent host interface for Codex
- pass the same adapter contract and recovery tests
- enable workflow version 3.0 only after capability qualification

## Settled Decisions

- Pi is the first managed-agent production adapter.
- Codex support is deferred and capability gated.
- Northstar is the deterministic lifecycle and policy authority.
- Root LLMs own task decomposition, semantic assessment, and correction decisions.
- Pi owns session execution and does not own workflow policy.
- Workflow YAML defines allowed profiles and invariants, not every concrete task.
- Root LLMs generate runtime task instances and dependencies.
- Root-selected task timeouts are bounded by root-role and runtime policy.
- Every required child must complete and be accepted before dependent work or stage advancement.
- Verification failure resumes the original implementation root by default.
- Same-owner corrections resume the original child by default.
- Reverification resumes the original verification root by default.
- Resume is preferred, compaction is second, replacement is last.
- Implementation and verification roots remain independent.
- Only the current stage root holds the active owner lease.
- No new lifecycle states or database tables are introduced.
- Raw transcripts and logs never become control-plane artifacts.
- Root self-assessment is required but cannot bypass deterministic or independent verification gates.
- Workflow-v3 acceptance requires real production Pi/GitHub/git/SQLite E2E evidence; test doubles and prepopulated intake do not qualify.
