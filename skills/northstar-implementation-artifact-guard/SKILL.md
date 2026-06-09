---
name: northstar-implementation-artifact-guard
description: Use when producing implementation_result artifacts in Northstar issue_to_pr_release implementation stages, especially after repeated role mismatch, missing pr.url, or workspace path/branch/head binding failures.
---

# Northstar Implementation Artifact Guard

## Stage micro-prompt (keep this behavior)
- Return exactly one JSON object.
- No markdown fences.
- No prose before/after JSON.
- No raw logs/transcripts/browser traces/full logs/secrets.

## One-pass SOP (small-model friendly)
1. **Lock identity first** (never change later):
   - `artifact_kind=implementation_result`
   - `role=implementation_agent`
   - `issue_number=task.issue.number`
2. **Build artifact from template** (below), then fill fields.
3. **Choose status once**:
   - `ready_for_verification | blocked | failed_retryable | failed_terminal`
   - `blocked/failed_retryable => retryable=true`
   - `ready_for_verification/failed_terminal => retryable=false`
4. **Collect workspace truth-source once** from `task.workspace.worktree_path_hint`:
   - `workspace_evidence.path_checked = task.workspace.worktree_path_hint` (same path, no rewrites).
   - Read branch/head from that path and copy into `workspace_evidence.observed_branch` and `workspace_evidence.observed_head_sha`.
5. **Only allow ready_for_verification** if all required fields + binding checks pass.
6. **Run self-check checklist** (below).
7. If any check fails, return **minimal `failed_retryable` template** instead of malformed ready output.

## Success template (`status=ready_for_verification`)
```json
{
  "schema_version": "1.0",
  "artifact_kind": "implementation_result",
  "issue_number": 0,
  "role": "implementation_agent",
  "status": "ready_for_verification",
  "observed_at": "2026-01-01T00:00:00.000Z",
  "summary": "implementation complete",
  "retryable": false,
  "pr": {
    "url": "https://github.com/owner/repo/pull/1",
    "number": 1,
    "head_ref": "northstar/1",
    "head_sha": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  },
  "changed_files": ["src/example.ts"],
  "commands_run": [{ "command": "npm test", "status": "passed" }],
  "self_check_summary": "artifact validated before output",
  "evidence": [{ "type": "test", "value": "npm test" }],
  "workspace_evidence": {
    "path_checked": ".northstar/runtime/worktrees/issue-1",
    "base_source": "origin/main",
    "base_commit": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    "expected_branch": "northstar/1",
    "observed_branch": "northstar/1",
    "expected_head_sha": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "observed_head_sha": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "matches_expected": true
  }
}
```

## Fallback template (`status=failed_retryable`)
```json
{
  "schema_version": "1.0",
  "artifact_kind": "implementation_result",
  "issue_number": 0,
  "role": "implementation_agent",
  "status": "failed_retryable",
  "observed_at": "2026-01-01T00:00:00.000Z",
  "summary": "missing required field or workspace/pr binding mismatch; see next-action list",
  "retryable": true
}
```

## Required + binding self-check (must all pass for ready)
- Required present: `pr.url, pr.number, pr.head_ref, pr.head_sha, changed_files, commands_run, self_check_summary, evidence, workspace_evidence.*`.
- `workspace_evidence.matches_expected=true`.
- `workspace_evidence.path_checked == task.workspace.worktree_path_hint` (same worktree path, no alternate path).
- `pr.head_ref == task.workspace.branch`.
- `workspace_evidence.expected_branch == task.workspace.branch`.
- `workspace_evidence.observed_branch == task.workspace.branch`.
- `pr.head_sha == workspace_evidence.expected_head_sha == workspace_evidence.observed_head_sha`.
- `pr.url`, `pr.number`, `pr.head_ref`, and `pr.head_sha` must describe the same PR created/reused for this issue branch (do not mix fields from different PRs).
- `artifact_kind/role/issue_number` still equal locked identity.

## Frequent failure signature -> prevention
- `agent result role must be implementation_agent` -> never modify locked `role`.
- `ARTIFACT_MISSING_FIELD at pr.url` -> never emit ready artifact without non-empty `pr.url`.
- `ARTIFACT_BINDING_MISMATCH` -> run path + branch + head binding checks literally before output.
- `workspace_evidence.path_checked` points to another issue worktree -> copy `task.workspace.worktree_path_hint` exactly; if uncertain, return `failed_retryable`.
- `agent result issue_number must be <N>` -> copy from `task.issue.number`, never infer from branch name.
