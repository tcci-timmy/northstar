---
name: northstar-release-artifact-guard
description: Use when producing release_result artifacts in Northstar issue_to_pr_release release stages, especially after repeated repo_root_sync field omissions, cleanup verification failures, or release role mismatch errors.
---

# Northstar Release Artifact Guard

## Stage micro-prompt (keep this behavior)
- Return exactly one JSON object.
- No markdown fences.
- No prose before/after JSON.
- No raw logs/transcripts/browser traces/full logs/secrets.

## One-pass SOP (small-model friendly)
1. **Lock identity first**:
   - `artifact_kind=release_result`
   - `role=release_agent`
   - `issue_number=task.issue.number`
2. Build from template, then choose status once:
   - `completed | blocked | failed_retryable | failed_terminal`
   - `blocked/failed_retryable => retryable=true`
   - `completed/failed_terminal => retryable=false`
3. Use `completed` only if every completed-gate check passes.
4. If any completed check fails, output `failed_retryable` (not optimistic completed).
5. Run final self-check.

## Self-recovery SOP (merge failure / conflict)
Use this flow whenever PR merge fails, `mergeable=CONFLICTING`, or `mergeStateStatus=DIRTY`.

1. **Preflight mergeability snapshot** (store in evidence):
   ```bash
   gh pr view "$PR_NUMBER" --repo "$REPO" --json number,state,isDraft,mergeable,mergeStateStatus,headRefName,baseRefName,headRefOid,url
   ```
2. **Decision gate**:
   - If `state!=OPEN` or `isDraft=true`: stop and return `blocked`.
   - If `mergeable=CONFLICTING` or `mergeStateStatus=DIRTY`: enter recovery branch flow (step 3).
   - Otherwise go to normal merge (step 4).
3. **Recovery branch flow (single pass, deterministic)**:
   ```bash
   git fetch origin "$BASE_REF" "$HEAD_REF"
   git checkout -B "$HEAD_REF" "origin/$HEAD_REF"
   git merge --no-ff --no-edit "origin/$BASE_REF"
   ```
   - Resolve conflict markers (`<<<<<<<`, `=======`, `>>>>>>>`) completely.
   - Keep both valid behaviors when hunks are additive (especially imports/tests/assertions).
   - Re-run required verification (at least `npm test` in the correct workspace).
   - Commit conflict resolution and push back to PR head:
     ```bash
     git add -A
     git commit -m "chore: resolve merge conflicts for release #$ISSUE_NUMBER"
     git push origin "$HEAD_REF"
     ```
   - Re-check mergeability with the same `gh pr view` command.
4. **Normal merge + confirmation**:
   ```bash
   gh pr merge "$PR_NUMBER" --repo "$REPO" --merge --delete-branch=false
   gh pr view "$PR_NUMBER" --repo "$REPO" --json state,mergedAt,mergeCommit
   ```
   - Only continue when `state=MERGED` and `mergeCommit.oid` is present.
5. **If recovery does not converge in one pass**:
   - Return `status=blocked` (or `failed_retryable` when appropriate), include concrete conflict evidence.
   - Do **not** emit optimistic `completed`.

## Conflict fallback template (`status=blocked`)
```json
{
  "schema_version": "1.0",
  "artifact_kind": "release_result",
  "issue_number": 0,
  "role": "release_agent",
  "status": "blocked",
  "observed_at": "2026-01-01T00:00:00.000Z",
  "summary": "PR is not mergeable (conflict/dirty); recovery attempted and requires follow-up",
  "retryable": true,
  "evidence": [
    { "type": "pr_mergeability", "value": "mergeable=CONFLICTING, mergeStateStatus=DIRTY" }
  ]
}
```

## Success template (`status=completed`)
```json
{
  "schema_version": "1.0",
  "artifact_kind": "release_result",
  "issue_number": 0,
  "role": "release_agent",
  "status": "completed",
  "observed_at": "2026-01-01T00:00:00.000Z",
  "summary": "release completed",
  "retryable": false,
  "release": {
    "confirmed": true,
    "merge_commit": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "local_sync": {
      "base_branch": "main",
      "synced": true,
      "local_head": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "remote_head": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "matches_remote": true
    },
    "repo_root_sync": {
      "status": "skipped",
      "reason": "repo_root_dirty"
    },
    "worktree_cleanup": {
      "path": ".northstar/runtime/worktrees/issue-1",
      "removed": true,
      "path_exists_after": false,
      "git_worktree_list_contains_path_after": false
    }
  },
  "issue_update": {
    "comment_summary": "Released via PR #1"
  },
  "evidence": [
    { "type": "merge_commit", "value": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }
  ]
}
```

## Fallback template (`status=failed_retryable`)
```json
{
  "schema_version": "1.0",
  "artifact_kind": "release_result",
  "issue_number": 0,
  "role": "release_agent",
  "status": "failed_retryable",
  "observed_at": "2026-01-01T00:00:00.000Z",
  "summary": "release evidence incomplete: missing sync/cleanup proof",
  "retryable": true
}
```

## Completed-gate self-check
- `release.confirmed=true` and `release.merge_commit` present.
- `release.local_sync`: `base_branch, synced=true, local_head, remote_head, matches_remote=true`.
- `release.repo_root_sync.status` is one of `synced|skipped|failed_retryable`.
  - If `synced`: must include `local_head`, `remote_head`, `matches_remote=true`.
  - Else: must include non-empty `reason`.
- `release.worktree_cleanup`: `path`, `removed=true`, `path_exists_after=false`, `git_worktree_list_contains_path_after=false`.
- `issue_update.comment_summary` present.
- `evidence` array present.
- `artifact_kind/role/issue_number` still match locked identity.

## Frequent failure signature -> prevention
- `ARTIFACT_MISSING_FIELD at release.repo_root_sync.local_head` -> never mark repo root sync as `synced` without heads.
- `ARTIFACT_MISSING_FIELD at release.repo_root_sync.matches_remote` -> include explicit boolean `matches_remote=true` when synced.
- cleanup reported removed but path still exists -> require both cleanup booleans false before completed.
- PR mergeability is `CONFLICTING`/`DIRTY` -> run recovery SOP first; if still unresolved, return `blocked` with mergeability evidence.
- `agent result role must be release_agent` -> never modify locked `role`.
