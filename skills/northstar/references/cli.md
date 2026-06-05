# Northstar CLI Reference

Use this reference when an agent needs to locate the Northstar CLI, inspect help, run preflight checks, or build an argv command without reading source.

## Location

Run runtime CLI commands from the Northstar repo root:

```bash
export NORTHSTAR_ROOT=/path/to/northstar
node --run northstar -- <command> --config /path/to/consumer/.northstar.yaml
```

The package binary is `northstar`. The development script equivalent is:

```bash
npm run northstar -- <command> --config /path/to/consumer/.northstar.yaml
```

Use an explicit consumer config path. Do not rely on the current working directory unless the user explicitly asks for local discovery.

Doctor/preflight is not a runtime CLI subcommand. Run it through the skill package script:

```bash
npm run skill:doctor -- --config /path/to/consumer/.northstar.yaml --require-ready
```

## Help

```bash
node --run northstar -- --help
node --run northstar -- watch --help
node --run northstar -- plan-issues --help
node --run northstar -- inspect --help
```

Some subcommands may currently return the top-level help. If detailed help is missing, use the command table below and `references/operations.md` / `references/recovery.md` instead of reading runtime source first.

If a sandbox reports `tsx listen EPERM /tmp/tsx-...pipe`, rerun the same command with normal filesystem permissions. That error means `tsx` could not create its IPC pipe; it is not evidence that Northstar CLI or the requested command is broken.

## Command Table

| Command | Use |
| --- | --- |
| `init` | Draft or initialize local Northstar runtime state. |
| `intake` | Ingest a GitHub issue into the runtime. |
| `start` | Start the current issue stage when ready. |
| `watch` | Repeatedly discover ready work, reconcile active work, and dispatch allowed stages. |
| `inspect` | Read runtime issue/project state and evidence. |
| `reconcile` | Reconcile a selected issue without taking over worker responsibilities. |
| `release` | Approve/start release when manual release is pending. |
| `repair-runtime` | Diagnose or repair runtime inconsistencies. Use `--dry-run` first. |
| `quarantine` | Operator-quarantine an invalid or contaminated runtime issue with `--issue` and `--reason`; records history and syncs progress/project state. |
| `retry-sync` | Retry projection/effect sync without changing lifecycle intent. |
| `resume` | Resume an operator-gated quarantined issue after diagnosis. |
| `plan-grill` | Ask the next planning question from a brief. |
| `plan-spec` | Produce a PRD/spec from a brief and answers. |
| `plan-implementation` | Produce an implementation plan from a spec. |
| `plan-issues` | Convert spec and plan into issue slices. Dry-run before apply. |

## Examples

```bash
npm run skill:doctor -- --config /path/to/consumer/.northstar.yaml --require-ready
node --run northstar -- inspect --config /path/to/consumer/.northstar.yaml --issue 15 --json
node --run northstar -- watch --config /path/to/consumer/.northstar.yaml --max-cycles 40 --interval-ms 5000 --log-json
node --run northstar -- release --config /path/to/consumer/.northstar.yaml --issue 15 --confirmed
node --run northstar -- repair-runtime --config /path/to/consumer/.northstar.yaml --issue 15 --dry-run
node --run northstar -- quarantine --config /path/to/consumer/.northstar.yaml --issue 15 --reason "validation run invalidated by runtime bug"
```
