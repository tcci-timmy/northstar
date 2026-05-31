# Northstar Vocabulary UAT Training Manual

Date: 2026-05-31

## 1. Overview And Goals

This manual records a real Northstar UAT executed against the consumer repository `paulpai0412/northstar-vocab-uat`.

The UAT goal is to use the Northstar skill to create a GitHub Project, create ordered GitHub issues, run Northstar software-development automation, merge real PRs, close real issues, verify the finished English vocabulary web app in a real browser, and document the process for future operators.

## 2. Evidence Log

| Time | Operator Intent | Northstar Skill Action | Evidence | Result |
| --- | --- | --- | --- | --- |
| 2026-05-31T12:33:01+08:00 | Start real UAT evidence capture | Created training manual and metrics file | `docs/training/northstar-vocab-uat-training-manual.md`, `docs/training/northstar-vocab-uat-metrics.json` | Passed |
| 2026-05-31T12:33:01+08:00 | Verify Northstar CLI readiness | Ran `node --run northstar -- --help` and `node --run northstar -- watch --help` | CLI help output listed command surface and watch options | Passed |
| 2026-05-31T12:33:01+08:00 | Verify Northstar coverage gate | Ran `npm run test:coverage` | 317 tests passed; requirement coverage 100%; code coverage total 94.73% statements, 85.69% branches, 96.89% functions, 94.73% lines | Passed |
| 2026-05-31T12:33:01+08:00 | Verify GitHub auth without exposing token | Ran `gh auth status` and `gh auth token >/dev/null` | Authenticated as `paulpai0412`; token value not printed | Passed |
| 2026-05-31T12:34:12+08:00 | Create real UAT consumer repository | Created GitHub repo and cloned it locally | [paulpai0412/northstar-vocab-uat](https://github.com/paulpai0412/northstar-vocab-uat), `/home/timmypai/apps/northstar-vocab-uat` | Passed |
| 2026-05-31T12:34:12+08:00 | Verify clean issue numbering precondition | Listed all GitHub issues in the new repo | `gh issue list` returned `[]`; issue #1-#6 plan remains valid | Passed |
| 2026-05-31T12:35:42+08:00 | Bootstrap Northstar in consumer repo | Ran Northstar skill config renderer for `/home/timmypai/apps/northstar-vocab-uat` | `.northstar.yaml` created with `software_development`, `issue_to_pr_release`, `northstar:ready`, `auto_release: true`, and env-based GitHub credential reference | Passed |
| 2026-05-31T12:35:42+08:00 | Verify config safety | Scanned `.northstar.yaml` for required signals and secret patterns | Required signals found; no `ghp_`, `github_pat_`, `sk-`, `OPENAI_API_KEY`, or `token:` secret values found | Passed |
| 2026-05-31T12:35:42+08:00 | Verify config load behavior | Ran `node --run northstar -- init --config /home/timmypai/apps/northstar-vocab-uat/.northstar.yaml --dry-run` after finding `inspect` requires `--issue` | Config loaded successfully; root cause recorded as plan/CLI mismatch, not runtime failure | Passed |
| 2026-05-31T12:35:42+08:00 | Publish consumer bootstrap config | Committed and pushed `.northstar.yaml` to consumer repo main | Consumer commit `7312a68` | Passed |
