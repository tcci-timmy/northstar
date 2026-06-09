# 2026-06-09 — Architecture deepening seams for reconcile/runtime/host execution

## Context

`cycle.ts`, SDK worker adapters, and release cleanup validation had high coupling:

- Reconcile paths repeated direct store commit calls.
- Codex/OpenCode/Pi workers repeated timeout and run-context envelope logic.
- Release cleanup safety checks lived inline in `software-dev-driver.ts`.
- Lifecycle policy helpers were duplicated across runtime, watch, and dashboard readers.
- `state-machine.ts` routed events through a giant switch, making per-event locality weaker.

## Decision

Introduce deep seams with focused responsibilities:

1. **Issue transition seam**
   - Add `src/orchestrator/issue-transition.ts` (`commitIssueTransition`, `assertNoOperatorMessages`).
   - Use in `cycle.ts` reconcile/start paths to centralize transition commit behavior.

2. **Host worker run envelope seam**
   - Add `src/adapters/host/worker-execution.ts`:
     - `resolveWorkerRunContext(...)`
     - `withExecutionTimeout(...)`
   - Reuse from `codex-worker.ts`, `opencode-worker.ts`, and `pi-worker.ts`.

3. **Release cleanup safety seam**
   - Add `src/orchestrator/software-dev-release-safety.ts`:
     - `validateReleaseCleanupSideEffects(...)`
     - `defaultReleaseCleanupVerifier`
   - Keep `software-dev-driver.ts` focused on orchestration, not path/worktree verification internals.

4. **Lifecycle policy seam**
   - Add `src/runtime/lifecycle-policy.ts`:
     - active/terminal lifecycle predicates
     - shared default stage and next-action mapping
   - Reuse in runtime repair, watch logger/command, and operator dashboard readers.

5. **Runtime event handler table**
   - Replace `state-machine.ts` giant switch routing with typed handler table dispatch while preserving event semantics.

## Consequences

- Better locality and easier targeted tests for each seam.
- Less duplicated timeout/lifecycle/release-cleanup logic.
- Lower change risk when adding event types or adjusting one host adapter.
- No runtime table/schema changes; existing control-plane invariants remain intact.

## Verification

- Added tests:
  - `tests/adapters/worker-execution.test.ts`
  - `tests/orchestrator/issue-transition.test.ts`
  - `tests/orchestrator/software-dev-release-safety.test.ts`
- Existing integration/unit suite (`npm test`) remains the regression gate.
