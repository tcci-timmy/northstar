# Task 2 Report: Add Workflow-v3 Managed-Agent Contracts

## Files Changed

- Created: `src/types/managed-agent.ts`
- Created: `tests/workflow/managed-agent-workflow.test.ts`
- Modified: `src/types/workflow.ts`
- Modified: `src/types/workflow-validation.ts`
- Modified: `src/adapters/host/capabilities.ts`
- Modified: `tests/index.test.ts`

## RED Evidence

Direct TDD command run before production changes:

```bash
node --disable-warning=ExperimentalWarning tests/workflow/managed-agent-workflow.test.ts
```

Observed failure:

- `workflow v3 accepts a Pi-qualified managed root`
- `WorkflowValidationError: WORKFLOW_INVALID_RUN_MODE at workflow.roles.implementation_root.run_mode: unsupported run mode managed_root`

This confirmed the new workflow-v3 managed-agent surface was not yet implemented.

## GREEN Evidence

Focused workflow-v3 command after production changes:

```bash
node --disable-warning=ExperimentalWarning tests/workflow/managed-agent-workflow.test.ts
```

Result:

- 3 tests passed
- 0 tests failed

Full suite command after focused green:

```bash
npm test
```

Result:

- 696 tests passed
- 0 tests failed

## Test Commands and Results

1. `node --disable-warning=ExperimentalWarning tests/workflow/managed-agent-workflow.test.ts`
   - RED before implementation: failed on unsupported `managed_root`
2. `node --disable-warning=ExperimentalWarning tests/workflow/managed-agent-workflow.test.ts`
   - GREEN after implementation: 3 passing, 0 failing
3. `npm test`
   - Full suite GREEN: 696 passing, 0 failing

## Implementation Summary

- Added the managed-agent contract types and persisted runtime record types in `src/types/managed-agent.ts`.
- Extended workflow normalization to support workflow version `3.0` managed roots, `agent_profiles`, and `required_host_capabilities`.
- Added stable validation codes for unknown child profiles, invalid delegation policy, and invalid session policy.
- Preserved workflow-v2 behavior and existing validation semantics outside the explicit workflow-v3 extensions.
- Re-exported managed host capability names/types from the host capabilities module for downstream usage.
- Added direct-value workflow-v3 acceptance tests and included them in the main test index.
- Deliberately deferred runtime artifact acceptance for `root_decision` and `task_result` to Task 5 as assigned by the implementation plan; `src/runtime/artifacts.ts` was not modified in Task 2.

## Self-Review

- Verified the change stayed within the task-owned file list plus this report.
- Verified the new tests are direct-value tests with no mocks or file-backed workflow fixtures.
- Verified workflow-v2 fixtures and validation tests still pass unchanged.
- Verified `package-lock.json` remained unstaged and untouched by this task.
- Reviewed the owned diff for formatting and scope; no additional issues found before commit.

## Review Fix Follow-Up

Additional direct regression coverage added for review feedback:

- workflow version guard for `run_mode: "managed_root"`
- missing `decision_artifact`
- missing and malformed `delegation`
- missing and malformed `session_policy`
- unknown `required_host_capabilities` enum entries

Focused RED from review follow-up:

```bash
node --disable-warning=ExperimentalWarning tests/workflow/managed-agent-workflow.test.ts
```

Observed failure before the follow-up production fix:

- `workflow v2 rejects managed_root run mode`
- `AssertionError [ERR_ASSERTION]: Missing expected exception`

This showed workflow version `2.0` was still accepting `managed_root`.

Focused GREEN after the follow-up fix:

```bash
node --disable-warning=ExperimentalWarning tests/workflow/managed-agent-workflow.test.ts
```

Result:

- 10 tests passed
- 0 tests failed

Full suite re-run after the follow-up fix:

```bash
npm test
```

Result:

- 703 tests passed
- 0 tests failed

Follow-up self-review:

- Verified the review fix stayed within Task 2 files.
- Verified `src/runtime/artifacts.ts` remains untouched and explicitly deferred to Task 5.
- Verified the added tests directly exercise controller-decided validation semantics without mocks or fixtures.

## Stable-Code Test Proof Follow-Up

Updated the direct managed-agent workflow tests to assert `WorkflowValidationError.code` and `path` using the same callback style as `tests/workflow/workflow-validation.test.ts`, instead of regex-matching thrown messages.

Stable-code scenarios covered directly:

- workflow version `2.0` rejects `run_mode: "managed_root"` with `WORKFLOW_INVALID_RUN_MODE`
- missing `decision_artifact` uses `WORKFLOW_FIELD_REQUIRED`
- missing `delegation` uses `WORKFLOW_INVALID_DELEGATION_POLICY`
- malformed `delegation` uses `WORKFLOW_INVALID_DELEGATION_POLICY`
- missing `session_policy` uses `WORKFLOW_INVALID_SESSION_POLICY`
- malformed `session_policy` uses `WORKFLOW_INVALID_SESSION_POLICY`
- unknown `required_host_capabilities` entry uses `WORKFLOW_FIELD_TYPE`
- known but unsupported required capability uses `WORKFLOW_UNSUPPORTED_HOST_CAPABILITY`

Focused verification after the test-proof upgrade:

```bash
node --disable-warning=ExperimentalWarning tests/workflow/managed-agent-workflow.test.ts
```

Result:

- 10 tests passed
- 0 tests failed

Full suite verification after the test-proof upgrade:

```bash
npm test
```

Result:

- 703 tests passed
- 0 tests failed

Test-proof self-review:

- Verified this follow-up changes only the direct workflow-v3 test file and the task report.
- Verified production code remained unchanged because the stronger assertions exposed no behavioral discrepancy.
- Verified the managed-agent validation tests now check stable machine-readable `code` and `path` values for every review-requested scenario.
