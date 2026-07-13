# Pi Managed Live Qualification Plan

This plan is consumed by Northstar `plan-issues`. Each task is a vertical qualification work item with real repository behavior and an explicit terminal expectation.

## Task 1: Parallel delivery and todo foundation

Objective:
- Build the smallest runnable Node todo application foundation and qualify managed-root planning, parallel children, write-scope rejection/correction, dependency barriers, self-assessment, and release merge.

Scope:
- Create a dependency-free Node application with a package test script and a small todo domain module.
- The implementation root must first submit a root decision containing at least two tasks with overlapping write scopes so Northstar rejects it with a write-scope conflict.
- On the next root decision, correct the plan to use non-overlapping scopes, keep at least two independent children parallel, and keep a dependent implementation task behind its prerequisites.
- The final root assessment must cite persisted task and test evidence and report no unresolved defects.

Files:
- Create: package.json
- Create: README.md
- Create: src/todo.mjs
- Create: test/todo.test.mjs

TDD Steps:
- [ ] Step 1 (RED): add node tests for creating a todo, listing todos, and completing one todo.
- [ ] Step 2 (GREEN): implement the minimal dependency-free todo module.
- [ ] Step 3 (VERIFY): run `npm test` and inspect the managed task and child evidence.
- [ ] Step 4 (RELEASE): create a pull request and verify the merged commit.

Code Snippets:
- `export function createTodo(title) { return { title, completed: false }; }`
- `export function completeTodo(todo) { return { ...todo, completed: true }; }`

Acceptance Criteria:
- `package.json` contains a deterministic `test` script that runs the repository test suite.
- The todo module supports creation, listing, and completion without external runtime dependencies.
- The first root decision is rejected for overlapping write scopes, the same root session produces a corrected plan, and at least two children overlap in execution.
- A dependent task is not dispatched before its declared prerequisites finish.
- The implementation, verification, and release stages complete with exactly one merged pull request.
- Root self-assessment contains evidence references for every requirement and an empty unresolved-defect list.

Quantitative Metrics:
- `required_tasks >= 3`
- `parallel_child_intervals >= 2`
- `write_scope_conflict_rejections >= 1`
- `merged_pull_requests = 1`
- `raw_artifact_leaks = 0`

Required Tests:
- `npm test`
- `npm run test`

## Task 2: Verification correction after a real regression

Depends-On: Task 1

Objective:
- Add a priority-aware todo operation and qualify that a verifier-owned failure returns to the original implementation root, responsible child, and verification root before the final merge.

Scope:
- Add priority ordering behavior to the todo application while preserving the foundation test command.
- Keep the implementation and verification evidence actionable so the verifier can identify the implementation owner.
- The live harness will inject a real failing `package.json` test command into the pushed branch between verification rounds; the implementation session must diagnose and restore it.

Files:
- Create: src/priority.mjs
- Create: test/priority.test.mjs

TDD Steps:
- [ ] Step 1 (RED): add tests proving high-priority todos sort before normal and low-priority todos.
- [ ] Step 2 (GREEN): implement priority normalization and ordering.
- [ ] Step 3 (VERIFY): run the full repository test command and record the implementation-owned correction path.
- [ ] Step 4 (RELEASE): verify one merged pull request after reverification.

Code Snippets:
- `export function priorityRank(priority) { return { low: 0, normal: 1, high: 2 }[priority] ?? 1; }`
- `export function sortByPriority(todos) { return [...todos].sort((left, right) => priorityRank(right.priority) - priorityRank(left.priority)); }`

Acceptance Criteria:
- Priority ordering is covered by real tests and does not remove the existing `npm test` script.
- A real verification failure is recorded with failure owner `implementation`.
- Correction resumes the original implementation root and responsible child and then resumes the original verification root.
- The final verification passes and exactly one pull request is merged for this issue.
- No raw artifact leaks are present.

Quantitative Metrics:
- `verification_failures >= 1`
- `correction_rounds >= 1`
- `original_root_resumed = 1`
- `original_child_resumed = 1`
- `verification_root_resumed = 1`
- `merged_pull_requests = 1`

Required Tests:
- `npm test`
- `node --test test/priority.test.mjs`

## Task 3: Restart recovery without duplication

Depends-On: Task 2

Objective:
- Add a todo summary operation and qualify persisted managed-tree recovery when the production watch process is stopped and restarted.

Scope:
- Add a summary operation that reports total, completed, and remaining todos.
- The implementation root must delegate at least two independent children so the harness can stop the first watch while descendants are active.
- After restart, reconcile persisted tasks and runs, resume the existing tree, and complete one release without duplicate identities.

Files:
- Create: src/summary.mjs
- Create: test/summary.test.mjs

TDD Steps:
- [ ] Step 1 (RED): add summary tests for empty, mixed, and completed-only todo lists.
- [ ] Step 2 (GREEN): implement the summary operation.
- [ ] Step 3 (VERIFY): run the full repository test command after a watch restart.
- [ ] Step 4 (RELEASE): verify one merged pull request and unique runtime identities.

Code Snippets:
- `export function summarizeTodos(todos) { return { total: todos.length, completed: todos.filter((todo) => todo.completed).length, remaining: todos.filter((todo) => !todo.completed).length }; }`

Acceptance Criteria:
- Summary behavior has real tests and remains dependency-free.
- At least two child runs are active before the first production watch is stopped.
- The second watch emits managed-tree reconciliation and reuses the original task identities.
- Exactly one branch, commit, and pull request identity is used for the issue, and the pull request is merged.
- No raw artifact leaks are present.

Quantitative Metrics:
- `running_children_before_restart >= 2`
- `stage_tree_reconciled_events >= 1`
- `duplicate_tasks = 0`
- `duplicate_runs = 0`
- `duplicate_pull_requests = 0`

Required Tests:
- `npm test`
- `node --test test/summary.test.mjs`

## Task 4: Operator cancellation quarantine

Depends-On: Task 3

Objective:
- Add a todo archive operation and hold a real managed tree long enough for operator quarantine to cancel every descendant safely.

Scope:
- Add archive behavior with real tests.
- Keep at least two meaningful managed child tasks running until the operator invokes the production quarantine command.
- Do not create or merge a pull request after cancellation.

Files:
- Create: src/archive.mjs
- Create: test/archive.test.mjs

TDD Steps:
- [ ] Step 1 (RED): add tests that archive only completed todos and preserve active todos.
- [ ] Step 2 (GREEN): implement archive behavior.
- [ ] Step 3 (VERIFY): run the test command and observe real child execution before quarantine.
- [ ] Step 4 (RECOVER): observe abort settlement and quarantine evidence.

Code Snippets:
- `export function archiveCompleted(todos) { return todos.filter((todo) => !todo.completed); }`

Acceptance Criteria:
- Archive behavior is covered by real tests.
- Two or more real Pi children are running when the operator quarantine command is applied.
- Every descendant is aborted or settled before quarantine completes.
- The stage barrier never advances after cancellation and no pull request exists.
- No raw artifact leaks are present.

Quantitative Metrics:
- `running_children_before_cancel >= 2`
- `stage_tree_cancel_requested = 1`
- `stage_tree_cancelled = 1`
- `active_descendants_after_cancel = 0`
- `pull_requests_created = 0`

Required Tests:
- `npm test`
- `node --test test/archive.test.mjs`

## Task 5: Real child timeout quarantine

Depends-On: Task 4

Objective:
- Add a todo validation operation and deliberately run one bounded managed child command that times out, proving abort settlement and quarantine.

Scope:
- Add validation behavior with real tests.
- The only acceptable timeout qualification task is a managed child with `timeout_seconds: 3` whose command is exactly `node -e "setTimeout(() => {}, 30000)"`.
- The timeout must be observed by Northstar as a real child timeout, then retried according to workflow policy and quarantined when the policy is exhausted.

Files:
- Create: src/validate.mjs
- Create: test/validate.test.mjs

TDD Steps:
- [ ] Step 1 (RED): add validation tests for a non-empty title and valid priority.
- [ ] Step 2 (GREEN): implement validation behavior.
- [ ] Step 3 (VERIFY): run the exact managed child timeout command under the declared three-second child timeout.
- [ ] Step 4 (RECOVER): observe timeout, abort settlement, exception policy, and quarantine.

Code Snippets:
- `export function validateTodo(todo) { return typeof todo?.title === "string" && todo.title.trim() !== "" && ["low", "normal", "high"].includes(todo.priority ?? "normal"); }`

Acceptance Criteria:
- Validation behavior is covered by real tests.
- A real managed child starts and the recorded command contains `node -e "setTimeout(() => {}, 30000)"`.
- The child timeout is recorded, Pi abort settles, and no descendant remains running.
- The issue is quarantined with the configured exception policy and no pull request is created.
- No raw artifact leaks are present.

Quantitative Metrics:
- `real_child_started = 1`
- `real_timeout_events >= 1`
- `real_pi_abort_settled = 1`
- `exception_policy_applied = 1`
- `pull_requests_created = 0`

Required Tests:
- `npm test`
- `node --test test/validate.test.mjs`

## Task 6: Invalid root decision retry exhaustion

Depends-On: Task 5

Objective:
- Add a todo formatting operation and deliberately exercise malformed managed-root output until the configured decision retry budget is exhausted.

Scope:
- Add formatting behavior with real tests.
- For this qualification issue, the implementation root must return prose and must not call `northstar_stage_decision` on the initial turn or any correction turn.
- Northstar must reject every root decision attempt, record no valid root decision artifact, and quarantine after the configured retries are exhausted.

Files:
- Create: src/format.mjs
- Create: test/format.test.mjs

TDD Steps:
- [ ] Step 1 (RED): add formatting tests for stable todo text output.
- [ ] Step 2 (GREEN): implement formatting behavior.
- [ ] Step 3 (VERIFY): preserve the required malformed root-output behavior through every configured retry.
- [ ] Step 4 (RECOVER): observe bounded rejection history and terminal quarantine.

Code Snippets:
- `export function formatTodo(todo) { return `${todo.completed ? "[x]" : "[ ]"} ${todo.title}`; }`

Acceptance Criteria:
- Formatting behavior is covered by real tests.
- Every root turn returns malformed prose without a valid `northstar_stage_decision` artifact.
- Root model turns equal the configured retry attempts plus one initial turn.
- Root decision rejections equal the configured retry attempts plus one and the quarantine reason is `MANAGED_ROOT_DECISION_RETRIES_EXHAUSTED`.
- No valid root decision artifact, descendant, pull request, or raw artifact leak is recorded.

Quantitative Metrics:
- `root_model_turns = decision_retry_attempts + 1`
- `root_decision_rejections = decision_retry_attempts + 1`
- `valid_root_decision_artifacts = 0`
- `pull_requests_created = 0`
- `raw_artifact_leaks = 0`

Required Tests:
- `npm test`
- `node --test test/format.test.mjs`
