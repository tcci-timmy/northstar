---
name: northstar-verification-artifact-guard
description: Use when producing verification_result artifacts in Northstar issue_to_pr_release verification stages, especially after repeated role mismatch, malformed feedback arrays, or workspace/browser evidence validation failures.
---

# Northstar Verification Artifact Guard

## Goal
Return one schema-valid `verification_result` JSON object with correct owner routing.

## Hard identity locks
- Read `Task JSON` first.
- `artifact_kind` must be `verification_result`.
- `role` must be `verifier_agent`.
- `issue_number` must equal `task.issue.number`.

## Allowed status values
- `pass`
- `blocked`
- `failed_retryable`
- `failed_terminal`

Retryability:
- `blocked` or `failed_retryable` => `retryable: true`
- `pass` or `failed_terminal` => `retryable: false`

## Required fields (always)
- `schema_version`
- `artifact_kind`
- `issue_number`
- `role`
- `status`
- `observed_at`
- `summary`
- `retryable`

## Extra required fields for `status=pass`
- `review.requirements_passed` (boolean)
- `review.code_review_passed` (boolean)
- `functional_review` object
- `browser_evidence` object
- If `browser_evidence.ran=true`: `browser_evidence.tests_passed > 0` and `browser_evidence.screenshots` non-empty array
- `workspace_evidence` object with matching expected/observed workspace facts
- `release_recommendation` must be `ready_for_release`

## Extra required fields for `status=failed_retryable`
- `failure_owner` must be `implementation` or `release`
- If `failure_owner=implementation`: `feedback_for_implementation` non-empty string array
- If `failure_owner=release`: `feedback_for_release` non-empty string array

## Anti-repeat policy
- Never output `role=implementation_agent` or `role=release_agent`.
- Never emit release-only payload trees (`release.*`, `issue_update.*`) in verification artifacts.
- If uncertain, emit `failed_retryable` (not malformed `pass`).

## Output contract
- Return exactly one JSON object.
- No markdown fences.
- No prose before/after JSON.
- No raw logs/transcripts/browser traces/full logs/secrets.
