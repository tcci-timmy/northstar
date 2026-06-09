---
name: northstar-implementation-artifact-guard
description: Use when producing implementation_result artifacts in Northstar issue_to_pr_release implementation stages, especially after repeated role mismatch, missing pr.url, or workspace branch/head binding failures.
---

# Northstar Implementation Artifact Guard

## Goal
Return one schema-valid `implementation_result` JSON object on first pass.

## Hard identity locks
- Read `Task JSON` first.
- `artifact_kind` must be `implementation_result`.
- `role` must be `implementation_agent`.
- `issue_number` must equal `task.issue.number`.

## Allowed status values
- `ready_for_verification`
- `blocked`
- `failed_retryable`
- `failed_terminal`

Retryability:
- `blocked` or `failed_retryable` => `retryable: true`
- `ready_for_verification` or `failed_terminal` => `retryable: false`

## Required fields (always)
- `schema_version`
- `artifact_kind`
- `issue_number`
- `role`
- `status`
- `observed_at`
- `summary`
- `retryable`

## Extra required fields for `status=ready_for_verification`
- `changed_files` (string array)
- `commands_run` (array)
- `self_check_summary` (string)
- `evidence` (array)
- `pr.url` (non-empty string)
- `pr.number` (number)
- `pr.head_ref` (string)
- `pr.head_sha` (string)
- `workspace_evidence.path_checked`
- `workspace_evidence.base_source`
- `workspace_evidence.base_commit`
- `workspace_evidence.expected_branch`
- `workspace_evidence.observed_branch`
- `workspace_evidence.expected_head_sha`
- `workspace_evidence.observed_head_sha`
- `workspace_evidence.matches_expected` (must be true)

Binding checks (must all pass):
- `pr.head_ref == task.workspace.branch`
- `workspace_evidence.expected_branch == task.workspace.branch`
- `workspace_evidence.observed_branch == task.workspace.branch`
- `pr.head_sha == workspace_evidence.expected_head_sha == workspace_evidence.observed_head_sha`

## Anti-repeat policy
If any required field or binding is uncertain:
- Do **not** emit malformed `ready_for_verification`.
- Emit `failed_retryable` with clear actionable summary.
- Keep `artifact_kind=implementation_result` and `role=implementation_agent`.

## Output contract
- Return exactly one JSON object.
- No markdown fences.
- No prose before/after JSON.
- No raw logs/transcripts/browser traces/full logs/secrets.
