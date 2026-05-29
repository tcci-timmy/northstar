import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { loadConfig } from "../config/load-config.ts";
import { compactWatchLogLine } from "../runtime/watch-logger.ts";
import { acquireFileWatchWriter } from "../runtime/watch-lock.ts";
import { SqliteControlPlaneStore } from "../runtime/store.ts";
import { createWatchLoop } from "../runtime/watch.ts";

export interface WatchCommandOptions {
  configPath: string;
  maxCycles?: number;
  intervalMs: number;
  logJson: boolean;
}

export function parseWatchOptions(args: string[]): WatchCommandOptions {
  return {
    configPath: optionValue(args, "--config") ?? ".northstar.yaml",
    maxCycles: numberOption(args, "--max-cycles"),
    intervalMs: numberOption(args, "--interval-ms") ?? 1000,
    logJson: args.includes("--log-json"),
  };
}

export async function runWatchCommand(args: string[], io: { log(line: string): void } = { log: console.log }): Promise<number> {
  const options = parseWatchOptions(args);
  const config = loadConfig(options.configPath);
  const runtimeDir = resolve(config.project.root, ".northstar/runtime");
  const dbPath = resolve(config.project.root, config.runtime.dbPath);
  await mkdir(runtimeDir, { recursive: true });
  const lockPath = join(runtimeDir, "watch.lock");
  let stopping = false;
  const onSigterm = () => {
    stopping = true;
  };
  process.once("SIGTERM", onSigterm);
  try {
    const loop = createWatchLoop({
      intervalMs: options.intervalMs,
      maxCycles: options.maxCycles,
      acquireWriter: async () => await acquireFileWatchWriter(lockPath),
      runCycle: async () => {
        const store = SqliteControlPlaneStore.open(dbPath);
        try {
          const activeIssues = store.listActiveIssues();
          const historyRows = activeIssues.reduce((total, issue) => total + store.listRecentHistory(issue.issue_id, 20).length, 0);
          io.log(compactWatchLogLine({
            event: "watch_cycle",
            active_issues: activeIssues.length,
            history_rows: historyRows,
            effects_started: 0,
          }));
          return { activeIssues: activeIssues.length, effectsStarted: 0 };
        } finally {
          store.close();
        }
      },
      sleep: async (ms) => await new Promise((resolveSleep) => setTimeout(resolveSleep, ms)),
      shouldStop: () => stopping,
    });
    const result = await loop.run();
    if (result.skipped_reason === "writer_lock_unavailable") {
      io.log(compactWatchLogLine({ event: "watch_skipped", reason: "writer_lock_unavailable" }));
      return 2;
    }
    io.log(compactWatchLogLine({ event: "watch_stopped", cycles: result.cycles }));
    return 0;
  } finally {
    process.off("SIGTERM", onSigterm);
  }
}

function optionValue(args: string[], option: string): string | undefined {
  const index = args.indexOf(option);
  return index === -1 ? undefined : args[index + 1];
}

function numberOption(args: string[], option: string): number | undefined {
  const value = optionValue(args, option);
  if (value === undefined) return undefined;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new Error(`${option} must be a non-negative integer`);
  }
  return parsed;
}
