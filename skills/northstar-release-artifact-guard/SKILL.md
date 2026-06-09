---
name: northstar-release-artifact-guard
description: Use when producing release_result artifacts in Northstar issue_to_pr_release release stages, especially after repeated repo_root_sync field omissions, cleanup verification failures, or release role mismatch errors.
---

# Northstar Release Artifact Guard

## Goal
Return one schema-valid `release_result` JSON object that passes completed-release checks.

## Hard identity locks
- Read `Task JSON` first.
- `artifact_kind` must be `release_result`.
- `role` must be `release_agent`.
- `issue_number` must equal `task.issue.number`.

## Allowed status values
- `completed`
- `blocked`
- `failed_retryable`
- `failed_terminal`

Retryability:
- `blocked` or `failed_retryable` => `retryable: true`
- `completed` or `failed_terminal` => `retryable: false`

## Required fields (always)
- `schema_version`
- `artifact_kind`
- `issue_number`
- `role`
- `status`
- `observed_at`
- `summary`
- `retryable`

## Extra required fields for `status=completed`
- `release.confirmed` must be true
- `release.merge_commit` non-empty string

### `release.local_sync` (required)
- `base_branch` string
- `synced` must be true
- `local_head` string
- `remote_head` string
- `matches_remote` must be true

### `release.repo_root_sync` (required)
- `status` must be one of: `synced`, `skipped`, `failed_retryable`
- If `status=synced`:
  - `local_head` required
  - `remote_head` required
  - `matches_remote` must be true
- If `status=skipped` or `failed_retryable`:
  - `reason` required

### `release.worktree_cleanup` (required)
- `path` string
- `removed` must be true
- `path_exists_after` must be false
- `git_worktree_list_contains_path_after` must be false

### Other required fields for completed
- `issue_update.comment_summary` non-empty string
- `evidence` array

## Anti-repeat policy
- Never output `role=implementation_agent` or `role=verifier_agent`.
- Never set `repo_root_sync.status=synced` without `local_head`, `remote_head`, and `matches_remote=true`.
- If sync or cleanup evidence is incomplete, emit `failed_retryable` instead of malformed `completed`.

## Output contract
- Return exactly one JSON object.
- No markdown fences.
- No prose before/after JSON.
- No raw logs/transcripts/browser traces/full logs/secrets.
