# Pi Managed Live Qualification

## Goal

Qualify the Pi-first workflow-v3 loop against six real GitHub work items in `tcci-timmy/northstar-todo`. The cases exercise successful parallel delivery, resumed verification correction, restart recovery, operator cancellation, child timeout, and bounded malformed root decisions.

## Decision

- Use the production `plan-issues` planning gate to create all six issues.
- Apply the `northstar:ready` intake label to every issue.
- Use real production `northstar intake`, `northstar watch`, Pi sessions, git worktrees, GitHub pull requests, and consumer SQLite state.
- The first three cases must complete and merge one pull request each.
- The last three cases must quarantine with no pull request.
- The qualification command remains mutation-gated and requires an immediate operator confirmation.

## Acceptance Criteria

- Six distinct GitHub issues exist in `tcci-timmy/northstar-todo` with the `northstar:ready` label.
- The parallel case records at least three required tasks, at least two overlapping child intervals, one rejected overlapping write-scope decision, a corrected root plan, and a merged pull request.
- The correction case resumes the original implementation root, responsible child, and verification root after a real verifier failure, then merges a pull request.
- The restart case reuses persisted task and run identities after watch restart and merges exactly one pull request.
- The cancellation case reaches quarantine after real Pi descendant abort settlement and creates no pull request.
- The timeout case observes the real child command `node -e "setTimeout(() => {}, 30000)"`, settles abort, quarantines, and creates no pull request.
- The invalid-output case consumes exactly the configured root decision retry budget plus the initial turn, records no valid root decision artifact, quarantines, and creates no pull request.
- All six cases report zero raw artifact leaks.

## Required Tests

- `npm test`
- `npm run test:coverage`
- `npm run test:coverage:requirements`
- `npm run test:e2e:full-live:pi-managed`

## Quantitative Metrics

- `live_issues_created = 6`
- `live_completion_prs_merged = 3`
- `live_quarantined_cases = 3`
- `live_raw_artifact_leaks = 0`
- `live_parallel_children_max >= 2`
- `live_duplicate_runs = 0`
- `live_duplicate_branches = 0`
- `live_duplicate_commits = 0`
- `live_duplicate_pull_requests = 0`
