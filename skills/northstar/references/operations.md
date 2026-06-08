# Northstar Operations Reference

Use this reference for setup, guided operation, planning, execution, status, and reporting.

## Phase Commands

- `/northstar-plan`: interactive planning entrypoint for grill, design-spec, implementation plan, and issue generation.
- `/northstar-setup`: initialize or validate consumer repo config, credentials, Project viewer, and runtime prerequisites.
- `/northstar-execute`: guided auto execution of ready issues through watch or a single-issue flow.
- `/northstar-observe`: inspect runtime, GitHub issue/PR, Project viewer, and progress evidence.
- `/northstar-recover`: diagnose and repair runtime, GitHub, and Project inconsistencies using aggressive recovery with guards.
- `/northstar-report`: produce a project completion report with issue, PR, merge, verification, and recovery evidence.

Common aliases: `/northstar-init`, `/northstar-watch`, `/northstar-status`, `/northstar-recovery`.

Planning aliases:

- `/northstar-grill` maps to `plan-grill --brief <path> --dry-run`.
- `/northstar-to-spec` maps to `plan-spec --brief <path> --answers <path> --out <spec>`.
- `/northstar-to-plan` maps to `plan-implementation --spec <path> --out <plan>`.
- `/northstar-to-issues` maps to `plan-issues --spec <path> --plan <path> --dry-run`.

Planning content contracts:

- `/northstar-grill` follows `northstar:planning-grill`: ask exactly one question at a time, walk the decision tree branch-by-branch, inspect code/docs instead of asking when the answer is discoverable, and wait for user approval before moving to design-spec or implementation. For UI topics, include UI design drill-down questions (screen inventory, style system, interaction states) and request ASCII wireframes.
- `/northstar-to-spec` follows `northstar:planning-spec`: synthesize the resolved grill context into a Superpowers-style design spec markdown (`# ... Design`, Goal/Decision/Architecture/...); do not interview the user again.
- `/northstar-to-plan` follows `northstar:implementation-planning`: create a runtime-ready execution contract from the approved design spec with checkbox steps, exact commands, expected outcomes, focused verification, commit boundaries, workflow-stage mapping, issue-slicing hints, and runtime/Project evidence expectations.
- `/northstar-to-issues` follows `northstar:issue-slicing`: convert the design spec and implementation plan into independently grabbable tracer-bullet vertical slices.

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
- "Show Northstar status."
- "Recover issue #123."
- "Recover stuck issues."
- "Open the Northstar Project viewer."
- "Sync the Northstar skill globally."
- "Guide me through a new Northstar project."
- "Use questions to run Northstar from init to completion."

## Interactive Ask-Question Workflow

Use this when the user wants an interactive Northstar automation flow for a consumer repo. Ask one short multiple-choice question at a time and wait for the user's answer before continuing. Do not perform file, GitHub, Project, issue, PR, or release mutations until the step explicitly reaches a confirmation gate.

After each answer:

1. Record the selected option in the working summary.
2. Run only read-only discovery needed for the next question.
3. State the next action and ask the next question.

### Step 1: Project Entry

Ask: `What should Northstar do with this project?`

- A. Initialize a new consumer repo
- B. Check an existing repo
- C. Take over existing GitHub issues

Read-only actions after the answer: run doctor/preflight, detect git root, GitHub remote, default branch, and existing `.northstar.yaml`.

### Step 2: Project Type

Ask: `What kind of project should this workflow produce or maintain?`

- A. Web app
- B. Library or backend
- C. Documentation or automation
- D. Other software-development project

Use `software_development` / `issue_to_pr_release` unless the user explicitly asks for a deferred domain.

### Step 3: GitHub Repository

Ask: `How should Northstar connect to GitHub?`

- A. Use the existing GitHub remote
- B. Create a new GitHub repo
- C. Local-only draft setup for now

GitHub Mutation Gate: before creating a repo or labels, show the exact repo owner/name, default branch, and command plan. Wait for explicit confirmation.

### Step 4: Project Viewer

Ask: `How should progress be shown in GitHub Projects?`

- A. Create or update GitHub Project viewer
- B. Use an existing Project
- C. Disable Project viewer for now

If enabled, plan fields and views before mutation. See `project-viewer.md`.

### Step 5: Issue Source

Ask: `How should Northstar create or select work items?`

- A. Generate issues from a spec and implementation plan
- B. Use existing GitHub issues with `northstar:ready`
- C. Manually draft the first batch of issues

For generated issues, dry-run first. Show issue titles, dependency markers, acceptance criteria, quantitative metrics, and secret-scan results. GitHub Mutation Gate: only create issues after explicit confirmation.

### Step 6: Scheduling

Ask: `How should issues be scheduled?`

- A. Single issue first
- B. Sequential dependency flow
- C. Parallel flow
- D. Mixed dependency graph

For parallel or mixed scheduling, confirm `runtime.development_capacity` and dependency ordering. Never dispatch dependency-blocked issues.

### Step 7: Execution Mode

Ask: `How should Northstar execute the work?`

- A. Manual one-issue run
- B. Watch daemon auto-runs northstar:ready
- C. Dry-run only

Configuration Gate: write `.northstar.yaml` only after the user confirms the draft. Execution Gate: before starting `watch`, `start`, `reconcile`, or `release`, show the exact `northstar` command argv and expected effects.

### Step 8: Monitoring

Ask: `How should I report progress while Northstar runs?`

- A. Concise status updates only
- B. Detailed issue/PR/Project table
- C. Browser-verified Project viewer monitoring

Progress reports must include active issues, lifecycle, GitHub Project `Status`, `Northstar Lifecycle`, current stage, PR URL, merge SHA, blockers, retryable failures, and next action.

### Step 9: Recovery Policy

Ask: `How should Northstar handle abnormal execution?`

- A. Auto-run low-risk reconcile and ask for risky actions
- B. Ask before every recovery action
- C. Stop immediately and report diagnostics

Classify failures as stale lock, expired lease, SDK failure, runtime invariant violations, artifact validation failures, verifier artifact rejection, Project projection mismatch, browser/UAT failure, exception, quarantined, or failed. Recovery Gate: medium/high-risk actions require explicit confirmation.

### Step 10: Completion Report

Ask: `What completion report do you need?`

- A. Short summary
- B. Full audit report
- C. Training-manual style report

Final reports must include repo URL, Project URL when enabled, issue URLs, PR URLs, merge SHAs, dependency order, browser/UAT evidence when applicable, recovery actions, unresolved blockers, and recommended next steps.

## Bootstrap

1. Run doctor checks.
2. Detect git root, GitHub remote, default branch, and existing `.northstar.yaml`.
3. Render a config draft with `runtime.auto_release: true`, `runtime.host_adapter: codex`, and `github.project.enabled: false`, plus a workflow file draft copied from `skills/northstar/templates/workflow.issue-to-pr-release.yaml`.
4. Plan labels and Project fields/views.
5. Show the draft summary, label plan, Project plan, and doctor command argv arrays.
6. Ask before writing `.northstar.yaml` and `.northstar/workflows/issue-to-pr-release.yaml`.
7. Ask separately before creating or mutating Project fields/views.

## Operate

Map issue operations to Northstar CLI command plans:

- `intake`
- `start`
- `reconcile`
- `release`
- `inspect`
- `watch`
- `run` maps to `watch`
- `status` maps to `inspect --summary`
- `recover` maps to `repair-runtime`

## Plan Issues

1. For `/northstar-grill`, read the brief and run `plan-grill --config <config> --brief <brief> --dry-run`. Use the returned `nextQuestion` as the only user-facing question.
2. Continue grilling until decisions that affect architecture, dependency order, verification, and Project/GitHub mutation gates are resolved. If a question can be answered by reading source, docs, config, history, or runtime state, inspect those instead of asking.
3. For `/northstar-to-spec`, run `plan-spec --config <config> --brief <brief> --answers <answers> --out <spec>` only after the grill direction is approved. Output must be a design markdown document (Goal/Decision/Architecture/...); UI design topics should carry ASCII wireframes in the spec.
4. For `/northstar-to-plan`, run `plan-implementation --config <config> --spec <spec> --out <plan>`.
5. For `/northstar-to-issues`, read the design spec and implementation plan named by the user, then run `plan-issues --config <config> --spec <spec> --plan <plan> --dry-run` by default.
6. Review generated titles, source spec/plan paths, dependency markers, AFK/HITL classification, vertical-slice scope, acceptance criteria, quantitative metrics, required tests, and secret-scan results.
7. Ask for explicit confirmation before issue creation; only run `plan-issues --apply --confirmed` after the GitHub Mutation Gate is approved.
8. Stop before mutation if the dependency graph has a cycle, an issue is a horizontal layer-only slice, granularity/dependencies are unapproved, or generated issue content contains secret-shaped values.

## Status And Report

Status reports are read-only. Summarize active issues, exception issues pending reconcile, quarantined issues, stale locks, ready issues, open PRs, Project mismatches, blocked items, and release evidence.
