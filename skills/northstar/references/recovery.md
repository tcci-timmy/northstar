# Northstar Recovery Reference

Use this reference when an issue is stuck, retrying, quarantined, failed, or difficult to interpret from the board.

## Lifecycle Semantics

| State | Meaning | Operator action |
| --- | --- | --- |
| `ready` | Ready to dispatch the current `stage_cursor` stage. | `start` or `watch`. |
| `running` | Implementation worker active. | Observe or reconcile only. |
| `verifying` | Verifier worker active. | Observe or reconcile only. |
| `verified` | Verification passed and release can be started. | Auto release may dispatch release; manual mode moves to `release_pending`. |
| `release_pending` | Waiting for human release approval. No worker is active. | Show/press `Approve Release`, then run `release --confirmed`. |
| `releasing` | Release worker active and owns git/merge/cleanup. | Observe or reconcile only. |
| `quarantined` | Automatic exception policy stopped and requires operator resume. | Inspect evidence before resume; do not clear fields blindly. |
| `completed` | Release confirmed and terminal cleanup recorded. | Report evidence. |

`release_pending` is not an active worker state. `releasing` is the active release state. A dashboard that cannot show both states is stale.

## Worker And Git Boundaries

- Implementation worker owns issue branch/worktree creation and code commits for the feature. It should reuse an existing issue worktree/branch on retry or resume unless the worktree is corrupt; prompts must say this explicitly.
- Verifier worker owns functional acceptance checks, tests, and browser/UI validation when the issue has UI acceptance criteria. It must return evidence, not just `pass`.
- Release worker owns PR merge, release evidence, managed sync worktree update, and issue worktree cleanup.
- If repo root cannot be checked out or pulled because it is dirty or on another branch, release may still complete when the managed sync worktree matches `origin/main` and `repo_root_sync` records `skipped` with the reason.
- Root/operator code must not run feature git operations for the worker. Root may repair Northstar runtime bugs, run read-only git status/log checks, or commit Northstar/pi-web code changes when the user explicitly asks.
- For local repo development, inspect scope with `git status -sb` and `git diff --stat`; stage explicit paths; commit separately per repo; push the current branch. Avoid `git add -A` when the worktree contains unrelated changes.

## Artifact And Retry Rules

- Artifacts must be contract-shaped before a worker finishes. Prompts should require the worker to self-check required fields against the contract.
- Implementation artifacts must include workspace evidence such as branch/worktree id, `base_source`, and `base_commit` so stale-base failures are diagnosable.
- Verifier `failed_retryable` must carry actionable feedback forward to the next implementation or release stage even when the artifact lacks a dedicated feedback field. Preserve status, stage, failing area, command output summary, and concrete next action.
- Route verifier failures by failure domain: product/build/test/UI acceptance failures return to implementation; GitHub mergeability, branch freshness, PR merge, local sync, or cleanup failures belong to release when the implementation artifact is otherwise accepted.
- Exception flow should retry the same stage under the same conditions first. After configured retries are exhausted, apply stage-aware field clearing and quarantine for human resume.
- Resuming from quarantine should continue with the original issue branch/worktree when available and healthy. It should not start a new worktree just because the issue was quarantined.

## Recover

1. Inspect runtime and GitHub state.
2. Diagnose stuck state.
3. Produce recovery options for stale locks, runtime invariants, artifact validation failures, verifier artifact rejections, failed or quarantined issues, stale branches or PRs, and Project projection failures.
4. Ask before medium or high-risk actions.

## Raw SQLite Inspection

Prefer `inspect --summary` or `inspect --issue <number>` for runtime state. If direct SQLite inspection is needed, read `.schema issue_history` and `.schema issues` before writing a query. Do not invent transition-table columns.

Runtime table contract:

- `issue_history` columns are `id`, `issue_id`, `sequence`, `event_type`, `payload_json`, and `created_at`.
- `issues` columns are `id`, `lifecycle_state`, `current_session_id`, `worktree_path`, `runtime_context_json`, `snapshot_json`, and `updated_at`; `issues` uses `id` as the issue key.
- Runtime reasons and recovery facts are inside JSON payloads. Query them with `json_extract(payload_json,'$.reason')`, `json_extract(payload_json,'$.reason_code')`, `json_extract(payload_json,'$.code')`, or `json_extract(payload_json,'$.lifecycle')`.

Read-only examples:

```bash
sqlite3 .northstar/runtime/control-plane.sqlite3 ".schema issue_history"
sqlite3 .northstar/runtime/control-plane.sqlite3 "select sequence,event_type,created_at,payload_json from issue_history where issue_id='github:69' order by sequence;"
sqlite3 .northstar/runtime/control-plane.sqlite3 "select sequence,event_type,created_at,json_extract(payload_json,'$.reason_code') as reason_code,json_extract(payload_json,'$.code') as code from issue_history where issue_id='github:69' order by sequence;"
sqlite3 .northstar/runtime/control-plane.sqlite3 "select id,lifecycle_state,updated_at,runtime_context_json from issues where id='github:69';"
```
