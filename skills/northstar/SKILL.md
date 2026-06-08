---
name: northstar
description: "Operate Northstar from a consumer repository: bootstrap config, run doctor checks, watch ready issues, operate one issue, observe progress, recover stuck issues, and sync this skill globally."
---

# Northstar Global Skill

Use this skill when the user asks to setup this repo for Northstar, check whether Northstar can run, watch ready issues, operate or inspect one issue, recover stuck issues, create Project viewer state, or deploy the Northstar skill to agents.

## Start Here

1. Treat the current directory as the consumer repository unless the user gives another path.
2. Prefer the local Northstar repo discovered by `NORTHSTAR_ROOT`; use package or `npx northstar` only when local mode is unavailable and the user confirms.
3. Use explicit `--config /path/to/consumer/.northstar.yaml` for every consumer operation.
4. Do not write `.northstar.yaml`, mutate GitHub, create issues, approve releases, or run recovery actions until the relevant gate says to do so.
5. Do not write secrets to config, docs, logs, SQLite history, worker prompts, Project fields, issue comments, or PR comments.

## CLI Location

Run runtime CLI commands from the Northstar repo root. The package binary is `northstar`; the development entrypoint is:

```bash
export NORTHSTAR_ROOT=/path/to/northstar
node --run northstar -- <command> --config /path/to/consumer/.northstar.yaml
```

`npm run northstar -- <command>` is the package-script equivalent. Doctor/preflight is a skill script, not a runtime CLI command: use `npm run skill:doctor -- --config /path/to/consumer/.northstar.yaml --require-ready`. Use `node --run northstar -- --help` and `node --run northstar -- watch --help` to inspect runtime command help. If the sandbox reports `tsx listen EPERM /tmp/tsx-...pipe`, rerun the same command with normal filesystem permissions; that error is an execution-environment block, not a Northstar CLI failure. See `references/cli.md`.

## Phase Command Model

Northstar uses phase workflow first. Prefer these phase commands over low-level CLI names:

| Command | Purpose |
| --- | --- |
| `/northstar-plan` | Interactive planning entrypoint for grill, spec, implementation plan, and issue generation. |
| `/northstar-setup` | Initialize or validate consumer repo config, credentials, Project viewer, and runtime prerequisites. |
| `/northstar-execute` | Guided auto execution of ready issues through watch or a single-issue flow. |
| `/northstar-observe` | Inspect runtime, GitHub issue/PR, Project viewer, and progress evidence. |
| `/northstar-recover` | Diagnose and repair runtime, GitHub, and Project inconsistencies using aggressive recovery with guards. |
| `/northstar-report` | Produce a project completion report with issue, PR, merge, verification, and recovery evidence. |

Common aliases: `/northstar-init`, `/northstar-watch`, `/northstar-status`, and `/northstar-recovery`.

Planning aliases: `/northstar-grill`, `/northstar-to-spec`, `/northstar-to-plan`, and `/northstar-to-issues`.
- `/northstar-grill` uses one-question-at-a-time decision tree prompts; when the brief is UI-related, include UI style/state questions and collect ASCII wireframes.
- `/northstar-to-spec` renders a Superpowers-style design markdown document (`# ... Design` with Goal/Decision/Architecture/Testing/etc.) from approved grill context.

`/northstar-execute` must use Guided auto by default: show the issue queue, dependency order, workflow, role, host adapter, release mode, and expected effects before starting watch. See `references/operations.md`.

## Core Rules

- Use safety-gated recovery. Low-risk inspect/reconcile actions may run automatically; medium/high-risk actions require confirmation.
- Do not take over implementation, verification, browser/UI testing, merge, branch, or worktree cleanup for Northstar issues. Those are worker responsibilities.
- The operator may observe, approve a manual release gate, run low-risk reconcile, or repair runtime bugs in Northstar itself.
- For Pi validation, set `runtime.host_adapter: pi` before creating validation issues and confirm doctor accepts `@earendil-works/pi-coding-agent`.
- If Project view APIs are unavailable, use Chrome automation after confirmation; do not tell the user to create views manually.

## Fast Path Commands

Replace issue numbers and repo paths. These commands are argv examples, not shell aliases:

```bash
npm run skill:doctor -- --config /path/to/consumer/.northstar.yaml --require-ready
node --run northstar -- inspect --config /path/to/consumer/.northstar.yaml --issue 15 --json
node --run northstar -- watch --config /path/to/consumer/.northstar.yaml --max-cycles 40 --interval-ms 5000 --log pretty --summary-interval 30 --color auto
node --run northstar -- release --config /path/to/consumer/.northstar.yaml --issue 15 --confirmed
node --run northstar -- reconcile --config /path/to/consumer/.northstar.yaml --issue 15
node --run northstar -- repair-runtime --config /path/to/consumer/.northstar.yaml --issue 15 --dry-run
```

Use GitHub CLI for read-only cross-checks when authenticated:

```bash
gh issue view 15 --repo owner/repo --json number,state,closedAt,labels,url
gh pr view 16 --repo owner/repo --json number,state,mergedAt,mergeCommit,headRefName,baseRefName,url
```

## Reference Index

Open the smallest reference that matches the task:

- `references/cli.md`: CLI entrypoint, help lookup, command table, and environment errors.
- `references/operations.md`: setup, guided questions, planning, execution, status, and reports.
- `references/recovery.md`: lifecycle states, worker/git boundaries, artifact retry routing, and Raw SQLite Inspection.
- `references/project-viewer.md`: Project fields, views, Chrome fallback, and browser verification gate.

## Escalation Checklist

Before acting, identify the gate:

- Config gate: show `.northstar.yaml` and workflow drafts before writing.
- GitHub mutation gate: show repo, labels, Project fields/views, issue list, and exact command plan before mutation.
- Execution gate: show the exact `northstar` command argv and expected effects before `watch`, `start`, `reconcile`, or `release`.
- Recovery gate: inspect runtime and GitHub evidence before quarantine resume, field clearing, branch repair, or Project repair.
