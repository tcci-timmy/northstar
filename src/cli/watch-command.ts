import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { loadConfig } from "../config/load-config.ts";
import type { RuntimeConfig } from "../config/schema.ts";
import type { GitHubReadyIssue } from "../adapters/github/issues.ts";
import { createProductionOrchestratorFromDefaultFactory } from "../orchestrator/production-factory.ts";
import type { ProductionProgressReporter } from "../orchestrator/cycle.ts";
import { SqliteControlPlaneStore } from "../runtime/store.ts";
import type { HistoryEntry, IssueSnapshot } from "../types/control-plane.ts";
import { createWatchLogFormatter, type WatchColorMode, type WatchIssueSummary, type WatchLogFormat } from "../runtime/watch-logger.ts";
import { acquireFileWatchWriter } from "../runtime/watch-lock.ts";
import { createWatchLoop } from "../runtime/watch.ts";

export interface WatchCommandOptions {
  configPath: string;
  maxCycles?: number;
  intervalMs: number;
  logFormat: WatchLogFormat;
  color: WatchColorMode;
  summaryIntervalSeconds: number;
}

export function parseWatchOptions(args: string[]): WatchCommandOptions {
  const parsed: WatchCommandOptions = {
    configPath: ".northstar.yaml",
    maxCycles: undefined,
    intervalMs: 1000,
    logFormat: "pretty",
    color: "auto",
    summaryIntervalSeconds: 30,
  };

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--log-json") {
      parsed.logFormat = "json";
      continue;
    }
    if (arg === "--log") {
      parsed.logFormat = parseLogFormat(requiredOptionValue(args, index, arg));
      index += 1;
      continue;
    }
    if (arg === "--color") {
      parsed.color = parseColorMode(requiredOptionValue(args, index, arg));
      index += 1;
      continue;
    }
    if (arg === "--summary-interval") {
      parsed.summaryIntervalSeconds = parseNonNegativeInteger(requiredOptionValue(args, index, arg), arg);
      index += 1;
      continue;
    }
    if (arg === "--config") {
      parsed.configPath = requiredOptionValue(args, index, arg);
      index += 1;
      continue;
    }
    if (arg === "--max-cycles") {
      parsed.maxCycles = parseNonNegativeInteger(requiredOptionValue(args, index, arg), arg);
      index += 1;
      continue;
    }
    if (arg === "--interval-ms") {
      parsed.intervalMs = parseNonNegativeInteger(requiredOptionValue(args, index, arg), arg);
      index += 1;
      continue;
    }
    if (arg.startsWith("--")) {
      throw new Error(`Unknown watch option: ${arg}`);
    }
    throw new Error(`Unexpected watch argument: ${arg}`);
  }

  return parsed;
}
export function createWatchOrchestratorRunner(options: {
  runCycle(): Promise<{ activeIssues: number; effectsStarted: number; historyRows?: number; summary?: Record<string, unknown> }>;
}) {
  return async () => {
    const result = await options.runCycle();
    return {
      activeIssues: result.activeIssues,
      effectsStarted: result.effectsStarted,
      historyRows: result.historyRows ?? 0,
      summary: result.summary ?? {},
    };
  };
}

export async function runWatchCycleWithProductionIntake(input: {
  intakeEnabled?: boolean;
  listReadyIssues(): Promise<GitHubReadyIssue[]>;
  orchestrator: {
    intakeIssue(input: { issueNumber: number; title: string; body: string; sourceUrl: string; labels: string[] }): Promise<unknown>;
    runCycle(input: { autoRelease: boolean; maxStarts: number }): Promise<{ activeIssues: number; effectsStarted: number; historyRows?: number }>;
  };
  maxStarts: number;
  autoRelease: boolean;
}): Promise<{ activeIssues: number; effectsStarted: number; historyRows?: number }> {
  const issues = input.intakeEnabled === false ? [] : await input.listReadyIssues();
  for (const issue of [...issues].sort((a, b) => a.number - b.number)) {
    await input.orchestrator.intakeIssue({
      issueNumber: issue.number,
      title: issue.title,
      body: issue.body,
      sourceUrl: issue.sourceUrl,
      labels: issue.labels,
    });
  }
  return await input.orchestrator.runCycle({
    autoRelease: input.autoRelease,
    maxStarts: input.maxStarts,
  });
}

export interface WatchCycleProduction {
  dependencies: {
    issueIntake: {
      listReadyIssues(): Promise<GitHubReadyIssue[]>;
    };
  };
  orchestrator: {
    intakeIssue(input: { issueNumber: number; title: string; body: string; sourceUrl: string; labels: string[] }): Promise<unknown>;
    runCycle(input: { autoRelease: boolean; maxStarts: number }): Promise<{ activeIssues: number; effectsStarted: number; historyRows?: number }>;
  };
}

export function createWatchCycleWithCachedProduction(input: {
  config: RuntimeConfig;
  autoRelease: boolean;
  maxStarts: number;
  intakeEnabled: boolean;
  progress?: ProductionProgressReporter;
  createProduction?: (input: {
    config: RuntimeConfig;
    usage: "watch";
    progress?: ProductionProgressReporter;
  }) => Promise<WatchCycleProduction>;
}): () => Promise<{ activeIssues: number; effectsStarted: number; historyRows?: number }> {
  const createProduction = input.createProduction ?? createProductionOrchestratorFromDefaultFactory;
  let cachedProduction: Promise<WatchCycleProduction> | undefined;
  const productionForCycle = (): Promise<WatchCycleProduction> => {
    if (!cachedProduction) {
      cachedProduction = createProduction({
        config: input.config,
        usage: "watch",
        ...(input.progress ? { progress: input.progress } : {}),
      }).catch((error) => {
        cachedProduction = undefined;
        throw error;
      });
    }
    return cachedProduction;
  };

  return async () => {
    const production = await productionForCycle();
    return await runWatchCycleWithProductionIntake({
      listReadyIssues: async () => await production.dependencies.issueIntake.listReadyIssues(),
      orchestrator: production.orchestrator,
      autoRelease: input.autoRelease,
      maxStarts: input.maxStarts,
      intakeEnabled: input.intakeEnabled,
    });
  };
}

export async function runWatchCommand(args: string[], io: { log(line: string): void } = { log: console.log }): Promise<number> {
  const options = parseWatchOptions(args);
  const config = loadConfig(options.configPath);
  const runtimeDir = resolve(config.project.root, ".northstar/runtime");
  await mkdir(runtimeDir, { recursive: true });
  const lockPath = join(runtimeDir, "watch.lock");
  const storePath = resolve(config.project.root, config.runtime.dbPath);
  const formatter = createWatchLogFormatter({
    format: options.logFormat,
    color: options.color,
    summaryIntervalSeconds: options.summaryIntervalSeconds,
    repo: config.project.name,
    isColorTerminal: Boolean(process.stdout.isTTY),
  });
  const emit = (event: Record<string, unknown>) => {
    for (const line of formatter.format(event)) {
      io.log(line);
    }
  };
  let stopping = false;
  const onSigterm = () => {
    stopping = true;
  };
  process.once("SIGTERM", onSigterm);
  try {
    const runCycleWithProduction = createWatchCycleWithCachedProduction({
      config,
      autoRelease: config.runtime.autoRelease,
      maxStarts: config.runtime.developmentCapacity,
      intakeEnabled: config.github.intake.enabled,
      progress: async (event) => {
        emit(event);
      },
    });
    const runner = createWatchOrchestratorRunner({
      runCycle: async () => await runCycleWithProduction(),
    });
    const loop = createWatchLoop({
      intervalMs: options.intervalMs,
      maxCycles: options.maxCycles,
      heartbeatIntervalMs: Math.max(1_000, Math.min(options.intervalMs, Math.floor(config.runtime.watchLockStaleSeconds * 1_000 / 3))),
      acquireWriter: async () => {
        const result = await acquireFileWatchWriter({
          path: lockPath,
          projectRoot: config.project.root,
          configPath: resolve(options.configPath),
          staleAfterSeconds: config.runtime.watchLockStaleSeconds,
        });
        return result.lease;
      },
      runCycle: async () => {
        const result = await runner();
        emit({
          event: "watch_cycle",
          active_issues: result.activeIssues,
          history_rows: result.historyRows,
          effects_started: result.effectsStarted,
          issues: readWatchIssueSummaries(storePath),
        });
        return { activeIssues: result.activeIssues, effectsStarted: result.effectsStarted };
      },
      onCycleProgress: async (event) => {
        emit(event);
      },
      sleep: async (ms) => await new Promise((resolveSleep) => setTimeout(resolveSleep, ms)),
      shouldStop: () => stopping,
    });
    const result = await loop.run();
    if (result.skipped_reason === "writer_lock_unavailable") {
      emit({ event: "watch_skipped", reason: "writer_lock_unavailable" });
      return 2;
    }
    emit({ event: "watch_stopped", cycles: result.cycles });
    return 0;
  } finally {
    process.off("SIGTERM", onSigterm);
  }
}

function requiredOptionValue(args: string[], index: number, option: string): string {
  const value = args[index + 1];
  if (value === undefined || value.startsWith("--")) {
    throw new Error(`${option} requires a value`);
  }
  return value;
}

function parseNonNegativeInteger(value: string, option: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new Error(`${option} must be a non-negative integer`);
  }
  return parsed;
}

function parseLogFormat(value: string): WatchLogFormat {
  if (value === "pretty" || value === "json") return value;
  throw new Error("--log must be pretty or json");
}

function parseColorMode(value: string): WatchColorMode {
  if (value === "auto" || value === "always" || value === "never") return value;
  throw new Error("--color must be auto, always, or never");
}

function readWatchIssueSummaries(storePath: string): WatchIssueSummary[] {
  let store: SqliteControlPlaneStore | undefined;
  try {
    store = SqliteControlPlaneStore.open(storePath);
    const snapshots = store.listIssues();
    const histories = store.listHistoriesByIssueId(snapshots.map((snapshot) => snapshot.issue_id));
    const now = new Date().toISOString();
    return snapshots
      .filter((snapshot) => snapshot.lifecycle_state !== "cancelled" && snapshot.lifecycle_state !== "failed")
      .map((snapshot) => issueSummaryFromSnapshot(snapshot, histories.get(snapshot.issue_id) ?? [], now));
  } catch {
    return [];
  } finally {
    store?.close();
  }
}

function issueSummaryFromSnapshot(snapshot: IssueSnapshot, history: HistoryEntry[], now: string): WatchIssueSummary {
  const issueNumber = issueNumberFromSnapshot(snapshot);
  const stage = currentStage(snapshot);
  const startedAt = firstHistoryAt(history) ?? snapshot.runtime_context_json.owner_lease?.last_heartbeat_at;
  const stageStartedAt = stageStartAt(history, stage) ?? startedAt;
  const latest = [...history].reverse().find((entry) => !entry.event_type.includes("heartbeat"));
  const exception = snapshot.runtime_context_json.exception;
  const childRun = latestChildRun(snapshot);
  const pr = prNumber(snapshot.runtime_context_json.pr);
  return {
    issueNumber,
    status: snapshot.lifecycle_state,
    lifecycleState: snapshot.lifecycle_state,
    stage,
    startedAt,
    stageStartedAt,
    hasException: snapshot.lifecycle_state === "exception" || exception?.state === "pending_reconcile",
    worker: childRun?.role,
    pr,
    lastEvent: latest ? latest.event_type.replaceAll("_", " ") : snapshot.lifecycle_state,
    next: nextAction(snapshot.lifecycle_state),
    age: durationLabel(startedAt, now),
    stageAge: durationLabel(stageStartedAt, now),
  };
}

function firstHistoryAt(history: HistoryEntry[]): string | undefined {
  return history.find((entry) => entry.created_at)?.created_at;
}

function stageStartAt(history: HistoryEntry[], stage: string | undefined): string | undefined {
  if (!stage) return undefined;
  const entries = [...history].reverse();
  if (stage === "implementation") return entries.find((entry) => entry.event_type === "owner_lease_acquired" || entry.event_type === "child_run_started")?.created_at;
  if (stage === "verification") return entries.find((entry) => entry.event_type === "verification_started" || (entry.event_type === "project_projection_synced" && entry.payload.lifecycle === "verifying"))?.created_at;
  if (stage === "release") return entries.find((entry) => entry.event_type === "release_started" || entry.event_type === "release_approval_required" || (entry.event_type === "project_projection_synced" && (entry.payload.lifecycle === "releasing" || entry.payload.lifecycle === "release_pending")))?.created_at;
  return undefined;
}

function currentStage(snapshot: IssueSnapshot): string | undefined {
  if (typeof snapshot.runtime_context_json.stage_cursor === "string") return snapshot.runtime_context_json.stage_cursor;
  if (snapshot.lifecycle_state === "running") return "implementation";
  if (snapshot.lifecycle_state === "verifying" || snapshot.lifecycle_state === "verified") return "verification";
  if (snapshot.lifecycle_state === "release_pending" || snapshot.lifecycle_state === "releasing") return "release";
  return undefined;
}

function latestChildRun(snapshot: IssueSnapshot) {
  return snapshot.runtime_context_json.child_runs?.at(-1);
}

function prNumber(value: unknown): number | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const number = record.prNumber ?? record.pr_number;
  return typeof number === "number" ? number : undefined;
}

function issueNumberFromSnapshot(snapshot: IssueSnapshot): number {
  const match = /(?:^|:)(\d+)$/.exec(snapshot.issue_id);
  return match ? Number(match[1]) : 0;
}

function nextAction(lifecycle: string): string {
  if (lifecycle === "ready") return "queued";
  if (lifecycle === "running") return "wait artifact";
  if (lifecycle === "verifying") return "wait verifier";
  if (lifecycle === "verified") return "wait release";
  if (lifecycle === "release_pending") return "await approval";
  if (lifecycle === "releasing") return "wait release";
  if (lifecycle === "exception") return "reconcile";
  if (lifecycle === "quarantined") return "operator";
  if (lifecycle === "completed") return "done";
  return "inspect";
}

function durationLabel(from: string | undefined, to: string): string | undefined {
  if (!from) return undefined;
  const deltaMs = Date.parse(to) - Date.parse(from);
  if (!Number.isFinite(deltaMs) || deltaMs < 0) return undefined;
  const seconds = Math.floor(deltaMs / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  if (hours < 24) return remainingMinutes > 0 ? `${hours}h${remainingMinutes}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  const remainingHours = hours % 24;
  return remainingHours > 0 ? `${days}d${remainingHours}h` : `${days}d`;
}
