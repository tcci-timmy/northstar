# Northstar Skill

This directory is the source of truth for the Northstar Codex skill.

## Layout

- `SKILL.md`: compact agent entrypoint, core rules, CLI location, and reference index.
- `references/cli.md`: CLI entrypoint, help lookup, command table, and environment errors.
- `references/operations.md`: setup, guided questions, planning, execution, status, and reports.
- `references/recovery.md`: lifecycle states, worker/git boundaries, artifact retry routing, and raw SQLite inspection.
- `references/project-viewer.md`: GitHub Project fields, views, Chrome fallback, and browser verification gate.
- `templates/`: portable config and workflow templates copied into consumer repos.

## Sync

Run from the Northstar repo root:

```bash
npm run skill:sync
```

This overwrites the global skill at `~/.codex/skills/northstar` or `%USERPROFILE%\.codex\skills\northstar`.

## Deploy To Agents

Run from the Northstar repo root:

```bash
npm run skill:install-agents
```

This deploys the full skill directory, including references and templates, to every supported agent location and updates OpenCode command bindings:

- Codex: `~/.codex/skills/northstar`
- OpenCode: `~/.opencode/skills/northstar` plus `~/.opencode/opencode.json` command and skill path entries
- Pi: `~/.pi/agent/skills/northstar` plus `~/.pi/agent/extensions/northstar`
- Pi-agent legacy: `~/.pi-agent/skills/northstar` plus `~/.pi-agent/northstar`

The installer returns a JSON object with `codex`, `opencode`, `pi`, and `piAgent` keys so operators can verify each target independently.

## Doctor

Run from the Northstar repo root. For a consumer repo, pass its config explicitly and keep `NORTHSTAR_ROOT` pointed at the real Northstar checkout:

```bash
export NORTHSTAR_ROOT=/path/to/northstar
npm run skill:doctor -- --json
npm run northstar -- doctor --config /path/to/consumer/.northstar.yaml --json
```

## Render Consumer Config

Run from a consumer repo:

```bash
npm run skill:render-config -- --cwd /path/to/consumer --json
```

Write only after reviewing the draft:

```bash
npm run skill:render-config -- --cwd /path/to/consumer --write --confirmed
```

## Operate A Consumer Issue

Use explicit config paths and let Northstar workers own feature git operations:

```bash
npm run northstar -- inspect --config /path/to/consumer/.northstar.yaml --issue 15 --json
npm run northstar -- watch --config /path/to/consumer/.northstar.yaml --max-cycles 40 --interval-ms 5000 --log-json
npm run northstar -- release --config /path/to/consumer/.northstar.yaml --issue 15 --confirmed
npm run northstar -- reconcile --config /path/to/consumer/.northstar.yaml --issue 15
```

`release_pending` means waiting for operator approval; `releasing` means release worker active. Implementation, verification, browser/UI validation, PR merge, branch/worktree cleanup, and release git operations belong to workers, not the operator.
