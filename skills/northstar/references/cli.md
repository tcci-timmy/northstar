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

For a consumer-repo-local watch, run this from the consumer repo or any child directory:

```bash
NORTHSTAR_ROOT=/path/to/northstar /path/to/northstar/scripts/northstar-watch-here.mjs
```

Cross-platform Node helper:

```bash
NORTHSTAR_ROOT=/path/to/northstar node /path/to/northstar/scripts/northstar-watch-here.mjs
```

Windows PowerShell wrapper:

```powershell
$env:NORTHSTAR_ROOT="C:\path\to\northstar"
& "C:\path\to\northstar\scripts\northstar-watch-here.ps1"
```

The helper discovers the consumer git root, uses `$CONSUMER_ROOT/.northstar.yaml` by default, changes into `NORTHSTAR_ROOT`, and runs `node --run northstar -- watch`. Optional overrides are `NORTHSTAR_CONFIG`, `NORTHSTAR_CONSUMER_ROOT`, `NORTHSTAR_WATCH_INTERVAL_MS`, `NORTHSTAR_WATCH_LOG`, `NORTHSTAR_WATCH_SUMMARY_INTERVAL`, `NORTHSTAR_WATCH_COLOR`, and `NORTHSTAR_NODE`.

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
| `plan-spec` | Produce a Superpowers-style design markdown (`# ... Design`) from a brief and answers. |
| `plan-implementation` | Produce an implementation plan from a spec. |
| `plan-issues` | Convert spec and plan into issue slices. Dry-run before apply. |

## Examples

```bash
npm run skill:doctor -- --config /path/to/consumer/.northstar.yaml --require-ready
node --run northstar -- inspect --config /path/to/consumer/.northstar.yaml --issue 15 --json
node --run northstar -- watch --config /path/to/consumer/.northstar.yaml --max-cycles 40 --interval-ms 5000 --log pretty --summary-interval 30 --color auto
node --run northstar -- watch --config /path/to/consumer/.northstar.yaml --max-cycles 40 --interval-ms 5000 --log-json
node --run northstar -- release --config /path/to/consumer/.northstar.yaml --issue 15 --confirmed
node --run northstar -- repair-runtime --config /path/to/consumer/.northstar.yaml --issue 15 --dry-run
node --run northstar -- quarantine --config /path/to/consumer/.northstar.yaml --issue 15 --reason "validation run invalidated by runtime bug"
```

For a human-operated long-running watch, prefer `--log pretty`; it suppresses heartbeat noise, emits important issue events, and periodically prints a per-issue management summary with status, stage, start time, total age, stage age, exception flag, PR, last event, and next action. Use `--summary-interval 0` to print the table every cycle. Keep `--log-json` or `--log json` for CI, scripts, and agent diagnostics.
