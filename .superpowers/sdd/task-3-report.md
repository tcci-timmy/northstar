# Task 3 Report: Add Runtime Configuration and Pi Capability Gates

## Scope

- Task brief: `/Users/timmy/apps/northstar-managed-loop/.superpowers/sdd/task-3-brief.md`
- Modified: `src/config/schema.ts`, `src/adapters/host/worker-factory.ts`, `src/orchestrator/production-dependencies.ts`, `skills/northstar/scripts/lib/doctor.mjs`, `tests/config/load-config.test.ts`, and `tests/skills/northstar-doctor.test.ts`.
- Created: this report.
- Deliberately untouched: the pre-existing `package-lock.json` worktree modification.

## Takeover and RED Evidence

The existing unstaged RED test edits were preserved in both requested test files. Before production edits, I ran:

```bash
node --disable-warning=ExperimentalWarning tests/config/load-config.test.ts
node --disable-warning=ExperimentalWarning tests/skills/northstar-doctor.test.ts
```

Observed failures:

- Config: managed-agent defaults were `undefined` and the parallel-per-root capacity check was missing.
- Doctor: the `managed_host` check did not exist for workflow 3.0, and the wrapper output did not contain `MANAGED_AGENT_HOST_NOT_QUALIFIED`.

## Implementation

- Added exported `ManagedAgentsRuntimeConfig` normalization with the version 3.0 defaults, positive bounded integer validation, and `defaultMaxParallelPerRoot <= maxActiveChildren`.
- Added and exported the fixed workflow-v3 capability baseline: `durable_session`, `fork_child`, `resume_session`, `abort_run`, `structured_decision`, and `parallel_children`.
- Added `assertManagedWorkflowHostReady`; `HostWorkerFactory` defaults omitted workflow versions to `2.0`, and production dependency construction passes `config.workflow.version`.
- Added a config-only doctor managed-host check. Workflow 3.0 requires Pi, reports `MANAGED_AGENT_HOST_NOT_QUALIFIED` for non-Pi hosts, reports the same required capability baseline, and contributes to `ready`.
- No workflow YAML is loaded by the factory or doctor gate. YAML-specific managed-agent requirements remain deferred to Task 9.

## GREEN Verification

Focused verification:

```bash
node --disable-warning=ExperimentalWarning tests/config/load-config.test.ts
node --disable-warning=ExperimentalWarning tests/skills/northstar-doctor.test.ts
npx tsx tests/adapters/host-worker-factory.test.ts
npx tsx tests/orchestrator/production-dependencies.test.ts
```

Results:

- Config: 15 passed, 0 failed.
- Doctor: 24 passed, 0 failed.
- Host worker factory: 3 passed, 0 failed.
- Production dependencies: 5 passed, 0 failed.

Full verification:

```bash
npm test
```

Result: 708 passed, 0 failed, including the post-commit rerun.

## Concerns

- Pi is treated as satisfying the fixed v3 baseline in the factory and config-only doctor gate. Detailed host/package/session checks remain outside this task and are covered by later managed-agent work.
- The unrelated `package-lock.json` change remains unstaged and is not part of the task commit.
