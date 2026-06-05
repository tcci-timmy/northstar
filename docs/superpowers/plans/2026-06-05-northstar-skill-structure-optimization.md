# Northstar Skill Structure Optimization Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Restructure the Northstar skill so agents can find CLI entrypoints, operating rules, recovery rules, and setup workflows without reading runtime source.

**Architecture:** Keep `skills/northstar/SKILL.md` as the compact routing entrypoint. Move detailed workflows into focused reference files under `skills/northstar/references/`, and update tests to assert the entrypoint links to those references while the references preserve required operational contracts.

**Tech Stack:** Markdown skill files, Node.js `node:test`, existing `npm test`, existing `npm run skill:install-agents` deployment script.

---

## File Structure

- Modify `skills/northstar/SKILL.md`: compact trigger, primary command model, high-risk boundaries, CLI entrypoint, and reference index.
- Create `skills/northstar/references/cli.md`: CLI location, package/bin/script entrypoints, help commands, command table, common failure notes.
- Create `skills/northstar/references/operations.md`: bootstrap, guided ask-question workflow, planning flow, execution flow, status reports.
- Create `skills/northstar/references/recovery.md`: lifecycle semantics, worker/git boundaries, artifact/retry routing, raw SQLite inspection.
- Create `skills/northstar/references/project-viewer.md`: GitHub Project fields, views, Chrome fallback, browser verification gate.
- Modify `skills/northstar/README.md`: mention the reference layout and deployment command.
- Modify `tests/skills/northstar-skill-files.test.ts`: verify `SKILL.md` remains compact and references detail files; move detailed content checks to the corresponding reference files.
- Verify `tests/skills/northstar-agent-commands.test.ts`: existing sync/install tests should pass because full skill directories include references.

## Task 1: Add Reference File Tests

- [ ] Update `tests/skills/northstar-skill-files.test.ts` to read `cli.md`, `operations.md`, `recovery.md`, and `project-viewer.md`.
- [ ] Assert `SKILL.md` links to each reference file and still includes `Northstar Global Skill`, core phase commands, `NORTHSTAR_ROOT`, `node --run northstar`, and the worker boundary warning.
- [ ] Move detailed checks:
  - interactive 10-step workflow and planning contracts into `operations.md`
  - Project field/view and Chrome fallback checks into `project-viewer.md`
  - raw SQLite, lifecycle, artifact/retry, and git boundary checks into `recovery.md`
  - CLI help and command entrypoint checks into `cli.md`
- [ ] Run `npm test -- tests/skills/northstar-skill-files.test.ts` and expect failure because references do not exist yet.

## Task 2: Create Reference Files

- [ ] Create `skills/northstar/references/cli.md` with:
  - `node --run northstar -- <command>` from the Northstar repo root
  - `npm run northstar -- <command>` as the package-script equivalent
  - package binary name `northstar`
  - explicit `--config /path/to/consumer/.northstar.yaml`
  - help commands: `node --run northstar -- --help`, `node --run northstar -- watch --help`
  - sandbox note for `tsx listen EPERM /tmp/tsx-...pipe`
- [ ] Create `operations.md` by moving phase command details, natural-language intents, interactive ask-question workflow, bootstrap, operate, plan issues, status, and report rules out of `SKILL.md`.
- [ ] Create `recovery.md` by moving lifecycle semantics, worker/git boundaries, artifact/retry rules, recover flow, and raw SQLite inspection out of `SKILL.md`.
- [ ] Create `project-viewer.md` by moving Project fields, views, Chrome fallback, and browser verification gate out of `SKILL.md`.

## Task 3: Rewrite SKILL.md As Compact Entry Point

- [ ] Keep frontmatter unchanged except only if description needs clearer triggers.
- [ ] Replace long workflow sections with:
  - one-paragraph overview
  - phase command model table
  - core rules
  - CLI location snippet
  - quick command examples
  - reference index
  - short escalation checklist
- [ ] Ensure `SKILL.md` stays agent-usable without reading references for common `inspect/watch/release/reconcile` actions.
- [ ] Ensure `SKILL.md` tells agents to open references before setup, recovery, Project viewer changes, or ambiguous operation.

## Task 4: Update README

- [ ] Add the reference layout.
- [ ] Keep sync/deploy commands:
  - `npm run skill:sync`
  - `npm run skill:install-agents`
  - `npm run skill:doctor -- --json`
- [ ] Keep examples portable; do not add host-specific absolute paths.

## Task 5: Verify And Deploy

- [ ] Run `git diff --check`; expect pass.
- [ ] Run `npm test -- tests/skills/northstar-skill-files.test.ts tests/skills/northstar-agent-commands.test.ts`; expect pass.
- [ ] Run `npm run skill:install-agents`; expect Codex/OpenCode/Pi/Pi-agent deployment output.
- [ ] Verify `git status -sb` includes only the intended skill docs/tests unless the deployment command updates no repo files.

## Self-Review

- Spec coverage: the plan covers CLI location/help, Skill.md structure, reference split, tests, and deployment.
- Placeholder scan: no `TBD`, `TODO`, or undefined files remain.
- Type consistency: paths use the existing `skills/northstar` and `tests/skills` layout.
