# Pi Managed Correction Replacement Plan

This one-issue plan replaces the correction qualification whose pull request was prematurely merged by the workspace-binding defect. It adds new repository behavior so the replacement is a real implementation case, not a replay or no-op.

## Task 2: Verification correction replacement with tag filtering

Objective:
- Add tag normalization and filtering to the todo application, then qualify that a verifier-owned real test regression returns to the original implementation root, responsible child, and verification root before release.

Scope:
- Add dependency-free tag behavior that normalizes tags and filters todos by a requested tag.
- Preserve the existing repository test command and all behavior already merged to `main`.
- The live harness injects a real failing `package.json` test command into the pushed branch before verification completes; the implementation session must diagnose and restore it.
- Keep implementation, verification, correction, and release evidence bounded and attributable to their original sessions.

Files:
- Create: src/tags.mjs
- Create: test/tags.test.mjs

TDD Steps:
- [ ] Step 1 (RED): add tests for tag normalization, duplicate removal, case-insensitive filtering, and no-match results.
- [ ] Step 2 (GREEN): implement the minimal dependency-free tag helpers.
- [ ] Step 3 (VERIFY): run the full repository tests, then observe the injected remote regression fail on the authoritative branch revision.
- [ ] Step 4 (CORRECT): resume the original implementation child to restore the test command and resume the original verification root.
- [ ] Step 5 (RELEASE): merge exactly one pull request created for this replacement issue after reverification passes.

Code Snippets:
- `export function normalizeTags(tags) { return [...new Set(tags.map((tag) => tag.trim().toLowerCase()).filter(Boolean))]; }`
- `export function filterByTag(todos, tag) { const expected = tag.trim().toLowerCase(); return todos.filter((todo) => normalizeTags(todo.tags ?? []).includes(expected)); }`

Acceptance Criteria:
- Tag normalization and filtering are covered by real Node tests and remain dependency-free.
- The pushed issue branch has exactly one pull request for this replacement qualification.
- A real verification failure is recorded against the injected authoritative remote revision with failure owner `implementation`.
- Correction resumes the original implementation root and responsible child, then resumes the original verification root.
- Final verification passes only after the test command is restored, and the release role merges the pull request.
- No managed implementation or verification task performs merge, issue closure, base-branch sync, branch deletion, or release cleanup.
- No raw artifact leaks are present.

Quantitative Metrics:
- `verification_failures >= 1`
- `correction_rounds >= 1`
- `original_root_resumed = 1`
- `original_child_resumed = 1`
- `verification_root_resumed = 1`
- `merged_pull_requests = 1`
- `raw_artifact_leaks = 0`

Required Tests:
- `npm test`
- `node --test test/tags.test.mjs`
