# Northstar Clean-Slate Runtime Design

## Status

- Date: 2026-05-29
- Status: proposed
- Project name: Northstar
- Target path: `/home/timmypai/apps/northstar`
- Scope: clean-slate TypeScript runtime engine for workflow-driven coding-agent orchestration

## Purpose

Northstar is a durable, SDK-first, workflow-driven control plane for coding-agent delivery workflows. It is not a coding agent and is not a replacement for OpenCode, Codex, Claude Code, or any other host runtime. It sits above host runtimes and owns durable workflow state, issue scheduling, root-session leases, background child handoff, verification/release policy, GitHub projection, local worktree sync, recovery, and audit.

The initial implementation must be a new TypeScript project, not a rewrite-in-place of the existing Python runtime. The old `autodev` repository is a reference for behavior and failure modes only. Northstar should not depend on old Python scripts at runtime.

## Design Decisions

### Clean-Slate Project

Northstar will live in `/home/timmypai/apps/northstar`.

The runtime implementation will be TypeScript/Node. Existing Python scripts from `/home/timmypai/apps/autodev/scripts` are not part of the new runtime surface. They may be read as historical reference during planning and implementation, but Northstar must not import, shell out to, or wrap them as compatibility commands.

### SDK-First Host Adapters

Northstar core must not call host CLIs directly as its primary runtime integration. It depends on a host adapter interface and prefers SDK-backed implementations.

Required host adapter operations:

- `startRootSession`
- `recordHeartbeat` or host-native session ping when supported
- `startBackgroundChild`
- `readRootStatus`
- `readChildStatus`
- `resumeHint`
- `capabilities`

OpenCode and Codex adapters should be SDK-first. CLI fallback may exist only as a debug/development adapter and must be explicit in config.

### Cross-Platform Runtime

Northstar must support Windows and Linux.

Rules:

- Use Node and TypeScript platform APIs for paths and processes.
- Represent external commands as argv arrays, not shell-chain strings.
- Do not depend on Bash, Zsh, POSIX job control, or `start_new_session`-style behavior.
- Keep OS-specific process handling behind a platform adapter.
- Keep git/worktree operations behind a git adapter.

### Unified Configuration

Consumer projects use `.northstar.yaml`.

Northstar runtime state lives under `.northstar/runtime/`.

Runtime settings should not be scattered across environment variables. Environment variables are allowed only for bootstrap/debug overrides:

- `NORTHSTAR_CONFIG`
- `NORTHSTAR_PROJECT_ROOT`
- `NORTHSTAR_DEBUG`

All normal runtime configuration must come from `.northstar.yaml`, be schema-validated, and be passed as a typed `RuntimeConfig` object. Runtime modules must not read arbitrary `process.env` values.

Example:

```yaml
schema_version: "1.0"

project:
  name: vocab1
  root: /home/timmypai/apps/vocab1

runtime:
  db_path: .northstar/runtime/control-plane.sqlite3
  host_adapter: opencode
  development_capacity: 1
  release_capacity: 1
  heartbeat_interval_seconds: 30
  lease_timeout_seconds: 180
  child_timeout_seconds: 7200

workflow:
  package: northstar/workflows/issue-to-pr-release
  id: issue_to_pr_release
  version: "1.0"

github:
  repo: owner/name
  sync:
    enabled: true
    retry_backoff_seconds: [30, 120, 600]

git:
  base_branch: main
  worktrees_dir: .northstar/runtime/worktrees
  sync_worktree_dir: .northstar/runtime/sync-worktrees/main

policy:
  github_sync_blocks_lifecycle: false
  quarantine_requires_operator: true
```

## Runtime Architecture

Northstar is organized around a small pure state machine plus adapters.

Suggested structure:

```text
src/
  cli/northstar.ts
  runtime/engine.ts
  runtime/state-machine.ts
  runtime/store.ts
  runtime/events.ts
  runtime/effects.ts
  runtime/policy.ts
  runtime/repair.ts
  adapters/host/opencode.ts
  adapters/host/codex.ts
  adapters/github/projector.ts
  adapters/git/worktrees.ts
  adapters/platform/process.ts
  adapters/platform/paths.ts
  config/load-config.ts
  config/schema.ts
  types/control-plane.ts
  types/host.ts
  types/workflow.ts
tests/
  runtime/
  adapters/
  config/
```

### Runtime Engine

`runtime/engine.ts` is the only orchestration loop.

Each engine cycle:

1. Load active issue snapshots from SQLite.
2. Load recent relevant `issue_history` facts.
3. Collect runtime events from DB facts, host adapters, operator commands, and effect results.
4. Evaluate the pure state machine.
5. Commit history and snapshot changes in one transaction.
6. Execute external effects only after the DB commit.
7. Record effect results as new history rows for the next cycle.

### State Machine

`runtime/state-machine.ts` is pure logic. It does not call the filesystem, shell, GitHub, host SDKs, or SQLite.

Input:

- issue snapshot
- workflow definition
- runtime events
- policy

Output:

- lifecycle transitions
- snapshot updates
- history entries
- effects
- operator messages

### Store

`runtime/store.ts` owns SQLite persistence.

Runtime control-plane tables remain:

- `issues`
- `issue_history`

Do not add additional runtime control-plane tables in the first implementation. New concepts such as owner leases, child runs, effect queues, and projection state live in `issues.runtime_context_json` and auditable `issue_history.payload_json`.

Every decision writes history before updating the issue snapshot.

## Workflow-Driven Execution

Northstar core does not hard-code `issue_worker -> pr_verifier -> release_worker`.

The engine provides primitives:

- lifecycle state
- owner lease
- stage cursor
- child run
- artifact fact
- gate result
- transition
- effect
- audit history

Workflow packages define roles, stages, gates, retry policies, and effects.

Example:

```yaml
workflow:
  id: issue_to_pr_release
  version: "1.0"

  roles:
    issue_worker:
      run_mode: background_child
      agent: build
      model: ""
      load_skills:
        - tdd
        - git-master
      artifact: worker_result
      timeout_seconds: 7200

    pr_verifier:
      run_mode: background_child
      agent: review
      load_skills:
        - review-work
        - browser-qa
      artifact: evidence_packet
      timeout_seconds: 7200

    release_worker:
      run_mode: background_child
      agent: release
      load_skills:
        - git-master
      artifact: release_result
      timeout_seconds: 3600

  stages:
    implementation:
      lifecycle_state: running
      role: issue_worker
      on_success: verification
      on_blocked: quarantined
      on_failed_retryable: implementation
      on_failed_terminal: failed

    verification:
      lifecycle_state: verifying
      role: pr_verifier
      on_pass: verified
      on_fail_retryable: implementation
      on_fail_terminal: failed

    release:
      lifecycle_state: release_pending
      role: release_worker
      on_success: completed
      on_blocked_transient: verified
      on_failed_terminal: failed
```

Consumer config may override role settings:

```yaml
workflow_overrides:
  roles:
    issue_worker:
      agent: codex-gpt-5.3
      load_skills:
        - tdd
        - playwright
```

The engine passes role settings to the host adapter. It must not hard-code skill names or host-specific role syntax.

## State Model

### Lifecycle State

Northstar keeps a small lifecycle set:

- `ready`
- `claimed`
- `running`
- `verifying`
- `verified`
- `release_pending`
- `completed`
- `failed`
- `quarantined`

Workflow definitions may map stages onto these lifecycle states, but the core lifecycle set stays stable for scheduling, repair, and operator inspection.

### Owner Lease

Any active issue must have one valid owner lease. Active means:

- `claimed`
- `running`
- `verifying`
- `release_pending`

`owner_lease` lives in `issues.runtime_context_json.owner_lease` and is audited in `issue_history`.

Required lease fields:

- `lease_id`
- `root_session_id`
- `role`
- `generation`
- `heartbeat_seq`
- `last_heartbeat_at`
- `expires_at`

`current_session_id` remains the operator resume pointer for the current root session. It is not the only liveness source.

`resume quarantined -> running` must create a new owner lease or reattach to a host-confirmed live root lease. Otherwise the transition is rejected.

### Background Child Runs

Child runs live in `issues.runtime_context_json.child_runs` and are audited in history.

Required fields:

- `child_run_id`
- `lease_id`
- `role`
- `status`
- `session_id`
- `started_at`
- `last_seen_at`
- `artifact_history_id`

Allowed statuses:

- `queued`
- `running`
- `succeeded`
- `blocked`
- `failed`
- `lost`

The state machine must not depend on foreground task return. It advances from child events and persisted artifact facts.

## Root Heartbeat and Subagent Contract

Root sessions are long-lived issue coordinators.

Root responsibilities:

- establish an owner lease
- write heartbeat events periodically
- start background child runs
- observe child status
- call reconcile or follow engine decisions

Root non-responsibilities:

- implementing issue scope directly
- performing final acceptance outside workflow role
- relying on foreground child task completion as lifecycle truth

Child responsibilities:

- execute assigned role
- submit the configured artifact or terminal outcome
- not create unrelated root sessions

Heartbeat updates lease liveness only. Artifact submission must not refresh root heartbeat.

## GitHub Projection

GitHub labels, issue body, status comments, project fields, and issue close are eventual projections.

Lifecycle transitions may enqueue projection effects. Projection failure is recorded as `issue_history` but must not move an issue into `failed` or `quarantined`.

`inspect` must show lifecycle state separately from projection state.

Projection attempts should include:

- `projection_target`
- `status`
- `attempt`
- `last_error`
- `next_retry_at`
- compact payload

## Release and Local Worktree Sync

Release lifecycle is separate from local projection cleanup.

Rules:

- `verified -> release_pending` requires release owner lease.
- `release_result status=success` with confirmed PR merge may transition to `completed`.
- Once PR merge is confirmed, local sync, issue close, project sync, or cleanup failure must not reverse `completed`.
- Failed local sync is a retryable projection/effect failure.

Local main sync uses a dedicated sync worktree:

`.northstar/runtime/sync-worktrees/main`

Do not run `git checkout main` or `git switch main` in the consumer root worktree.

Issue worktree cleanup is a retryable effect. Cleanup success clears `issue_worktree_path` and `issues.worktree_path` projections.

## Runtime Repair

Northstar provides:

`northstar repair-runtime --project-root <project>`

The command normalizes older or inconsistent DB snapshots into new invariants without deleting audit history.

Repair behaviors:

- active issue without valid owner lease becomes `quarantined` unless latest artifacts prove a stable later state
- terminal issue with stale session/cursor projections has those projections cleared
- ready issue with stale session fence has session fence cleared
- merged release with failed local sync is normalized to `completed` plus retryable projection failure
- each repair action writes `admin_action` history

Repair must not add runtime tables or raw log artifacts.

## CLI Surface

Initial clean CLI:

- `northstar init`
- `northstar intake`
- `northstar start`
- `northstar reconcile`
- `northstar reconcile-workspace`
- `northstar heartbeat`
- `northstar release`
- `northstar repair-runtime`
- `northstar inspect`
- `northstar retry-sync`

CLI commands load `.northstar.yaml`, validate config, create an engine command, and call engine APIs.

## Quantifiable Acceptance Criteria

### AC-01 Project

- `/home/timmypai/apps/northstar/package.json` exists.
- `npm test` runs from `/home/timmypai/apps/northstar`.
- Runtime source lives under `/home/timmypai/apps/northstar/src`.
- No runtime source imports from or shells out to `/home/timmypai/apps/autodev/scripts/*.py`.

### AC-02 Config

- `.northstar.yaml` fixture loading is covered by automated tests.
- Schema validation covers at least 20 config fields.
- Only `NORTHSTAR_CONFIG`, `NORTHSTAR_PROJECT_ROOT`, and `NORTHSTAR_DEBUG` may be read directly from `process.env`.
- A test fails if runtime modules read any other environment variable directly.

### AC-03 SQLite Store

- Store initialization creates exactly two runtime control-plane tables: `issues` and `issue_history`.
- Store tests cover append-history-before-update ordering.
- Store tests cover transaction rollback when snapshot update fails after history append is staged.
- Store tests cover idempotent command/effect result recording.

### AC-04 Workflow Generality

- At least two workflow fixtures pass validation and execution tests:
  - `issue_to_pr_release`
  - one workflow that does not include a release stage
- A test proves the engine can execute both workflows without hard-coded role-chain logic.

### AC-05 Role Configuration

- Tests cover at least 6 role override cases across `agent`, `model`, `load_skills`, `run_mode`, `timeout_seconds`, and `retry_policy`.
- Host adapter start requests include the configured role agent and skills.

### AC-06 Owner Lease

- Duplicate active owner lease acquisition for the same issue fails.
- `resume quarantined -> running` without a new or host-confirmed live lease is rejected.
- `resume quarantined -> running` with a valid new lease succeeds.
- Active lifecycle states without lease are reported as invariant violations by repair/inspect.

### AC-07 Heartbeat

- Heartbeat increments `owner_lease.heartbeat_seq`.
- Heartbeat updates `last_heartbeat_at` and `expires_at`.
- Artifact submission does not update lease heartbeat fields.
- Tests cover active, expired, and unknown host liveness cases.

### AC-08 Background Child Runs

- Fake host integration starts a background `issue_worker` child.
- Child artifact submission advances the workflow to the next configured stage.
- Root session does not need to wait for foreground child completion in tests.
- Child run records include `child_run_id`, `lease_id`, `role`, `status`, `session_id`, and timestamps.

### AC-09 GitHub Projection

- Tests simulate label sync failure, project sync failure, body/comment sync failure, and issue close failure.
- In all projection failure tests, lifecycle state remains unchanged.
- Each failure records retryable projection history with `projection_target`, `status=failed`, `last_error`, and `next_retry_at`.

### AC-10 Release Semantics

- PR merge success transitions issue to `completed`.
- Local main sync failure after confirmed merge does not move issue from `completed` to `failed`.
- Issue worktree cleanup failure after confirmed merge does not move issue from `completed` to `failed`.
- Failed local sync and cleanup each produce retryable effect history.

### AC-11 Worktree Sync

- Local main sync uses `.northstar/runtime/sync-worktrees/main`.
- Tests assert consumer root worktree does not receive `git checkout main` or `git switch main`.
- Tests cover sync worktree creation, reuse, failure, and repair.

### AC-12 Cross-Platform

- Path adapter tests include Linux-style and Windows-style fixture paths.
- Process adapter tests verify external commands are represented as argv arrays.
- No production code constructs shell-chain command strings containing `&&`, `||`, or `;` for runtime execution.

### AC-13 Runtime Repair

- A fixture modeled on the observed `vocab1` issue #35 loop is repaired so 3 consecutive reconcile cycles do not produce `running -> quarantined -> running` oscillation.
- A fixture modeled on the observed `vocab1` issue #64 release/local-sync failure preserves or restores `completed` when merge is confirmed.
- Repair writes compact `admin_action` history for every snapshot mutation.

### AC-14 Inspect

- `northstar inspect` output includes separate sections for:
  - lifecycle
  - lease
  - child runs
  - projection sync
- Inspect tests verify stale projections are visible without changing lifecycle state.

### AC-15 Test Gate

- `npm test` passes.
- Test files exist for state machine, store, config, workflow, adapters, repair, and inspect.
- State machine tests include at least 25 transition/event cases.

## Dependency Decision Gate

Before implementation starts, the project must add a short dependency decision record under `docs/decisions/` that pins these choices:

- OpenCode SDK package and version range
- Codex SDK package and version range
- SQLite package
- workflow package format for version 1
- npm package name

The first implementation should prefer YAML workflow packages because they are easy for operators to inspect and override. TypeScript workflow modules may be added later only if a real workflow needs executable extension points.
