---
name: northstar
description: Operate Northstar from a consumer repository: bootstrap config, run doctor checks, watch ready issues, operate one issue, observe progress, recover stuck issues, and sync this skill globally.
---

# Northstar Global Skill

Use this skill when the user asks to set up, operate, observe, or recover Northstar in a consumer repository.

## Core Rules

- Treat the current directory as the consumer repository unless the user gives another path.
- Do not write `.northstar.yaml` until the user confirms the generated draft.
- Do not create or modify GitHub Projects, fields, or views until the user confirms.
- Do not write secrets to config, docs, logs, SQLite history, worker prompts, Project fields, issue comments, or PR comments.
- Use Northstar CLI through an explicit `--config` path.
- Prefer the local Northstar repository discovered by `NORTHSTAR_ROOT` or doctor checks.
- Use package or `npx northstar` mode only when configured or when local mode is unavailable and the user confirms.
- Use safety-gated recovery. Low-risk inspect/reconcile actions may run automatically; medium/high-risk actions require confirmation.

## Natural Language Intents

- "Set up this repo for Northstar."
- "Setup this repo for Northstar."
- "Check whether Northstar can run here."
- "Start watching ready issues."
- "Run issue #123."
- "Inspect issue #123."
- "Release issue #123."
- "Plan issues from this spec and implementation plan."
- "Show Northstar progress."
- "Recover issue #123."
- "Recover stuck issues."
- "Sync the Northstar skill globally."

## Workflows

### Bootstrap

1. Run doctor checks.
2. Detect git root, GitHub remote, default branch, and existing `.northstar.yaml`.
3. Render a config draft with `runtime.auto_release: true`, `runtime.host_adapter: codex`, and `github.project.enabled: false`.
4. Show the draft summary.
5. Ask before writing `.northstar.yaml`.

### Operate

Map issue operations to Northstar CLI command plans:

- `intake`
- `start`
- `reconcile`
- `release`
- `inspect`
- `watch`

### Plan Issues

1. Read the design spec and implementation plan named by the user.
2. Generate issue drafts with the Spec-To-Issues intake helper in `dry-run` mode by default.
3. Review generated titles, source spec/plan paths, dependency markers, acceptance criteria, quantitative metrics, required tests, and secret-scan results.
4. Ask for explicit confirmation before `apply`; only proceed when `confirmed === true`.
5. Stop before mutation if the dependency graph has a cycle or generated issue content contains secret-shaped values.

### Recover

1. Inspect runtime and GitHub state.
2. Diagnose stuck state.
3. Produce a recovery report.
4. Ask before medium or high-risk actions.
