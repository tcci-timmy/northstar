---
name: northstar-verification-artifact-guard
description: Use when producing verification_result artifacts in Northstar issue_to_pr_release verification stages, especially after repeated role mismatch, malformed feedback arrays, or workspace/browser evidence validation failures.
---

# Northstar Verification Artifact Guard

## Stage micro-prompt (keep this behavior)
- Return exactly one JSON object.
- No markdown fences.
- No prose before/after JSON.
- No raw logs/transcripts/browser traces/full logs/secrets.

## One-pass SOP (small-model friendly)
1. **Lock identity first**:
   - `artifact_kind=verification_result`
   - `role=verifier_agent`
   - `issue_number=task.issue.number`
2. Build from template, then choose status once:
   - `pass | blocked | failed_retryable | failed_terminal`
   - `blocked/failed_retryable => retryable=true`
   - `pass/failed_terminal => retryable=false`
3. Use `pass` only when pass-gate fields are complete.
4. **Browser hard gate**: if `browser_evidence.required=true`, you must set `browser_evidence.ran=true` and include positive `tests_passed` plus non-empty `screenshots`.
5. If pass-gate fails, use `failed_retryable` with correct owner + feedback array.
6. Run self-check checklist.

## Success template (`status=pass`)
```json
{
  "schema_version": "1.0",
  "artifact_kind": "verification_result",
  "issue_number": 0,
  "role": "verifier_agent",
  "status": "pass",
  "observed_at": "2026-01-01T00:00:00.000Z",
  "summary": "verification passed",
  "retryable": false,
  "review": {
    "requirements_passed": true,
    "code_review_passed": true
  },
  "functional_review": {
    "required": false,
    "status": "pass"
  },
  "browser_evidence": {
    "required": false,
    "ran": true,
    "tests_passed": 1,
    "screenshots": ["evidence/browser.png"]
  },
  "workspace_evidence": {
    "path_checked": ".northstar/runtime/worktrees/issue-1",
    "expected_branch": "northstar/1",
    "observed_branch": "northstar/1",
    "expected_head_sha": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "observed_head_sha": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "matches_expected": true
  },
  "release_recommendation": "ready_for_release"
}
```

## Fallback template (`status=failed_retryable`)
```json
{
  "schema_version": "1.0",
  "artifact_kind": "verification_result",
  "issue_number": 0,
  "role": "verifier_agent",
  "status": "failed_retryable",
  "observed_at": "2026-01-01T00:00:00.000Z",
  "summary": "verification failed; owner-specific actionable feedback attached",
  "retryable": true,
  "review": {
    "requirements_passed": false,
    "code_review_passed": false
  },
  "failure_owner": "implementation",
  "feedback_for_implementation": ["fix failing condition with reproducible steps"]
}
```

## Pass-gate self-check
- `review.requirements_passed` and `review.code_review_passed` are booleans.
- `functional_review` exists.
- `browser_evidence` exists.
- If `browser_evidence.required=true`: `browser_evidence.ran` must be `true`.
- If `browser_evidence.required=true` or `browser_evidence.ran=true`: `tests_passed > 0` and `screenshots` non-empty.
- `workspace_evidence` is present and matched.
- `release_recommendation=ready_for_release`.
- `artifact_kind/role/issue_number` still match locked identity.

## Retryable-failure self-check
- `failure_owner` is exactly `implementation` or `release`.
- If `implementation`: non-empty `feedback_for_implementation`.
- If `release`: non-empty `feedback_for_release`.
- Never include release artifact trees (`release.*`, `issue_update.*`) in verification output.

## Frequent failure signature -> prevention
- `agent result role must be verifier_agent` -> never modify locked `role`.
- feedback validation errors -> owner + matching feedback array must be paired.
- `ARTIFACT_BROWSER_EVIDENCE_REQUIRED at browser_evidence.ran` -> never return `pass` with `browser_evidence.required=true` and `ran=false`.
- browser evidence pass failures -> when browser is required or ran, always include `tests_passed>0` and non-empty `screenshots`.
