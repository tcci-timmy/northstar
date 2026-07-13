import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";

export interface ManagedPiLiveEnv {
  configPath: string;
  repo: "tcci-timmy/northstar-todo";
  parallelIssue: number;
  correctionIssue: number;
  restartIssue: number;
  cancellationIssue: number;
  timeoutIssue: number;
  invalidOutputIssue: number;
}

const issueKeys = [
  "NORTHSTAR_LIVE_PARALLEL_ISSUE",
  "NORTHSTAR_LIVE_CORRECTION_ISSUE",
  "NORTHSTAR_LIVE_RESTART_ISSUE",
  "NORTHSTAR_LIVE_CANCELLATION_ISSUE",
  "NORTHSTAR_LIVE_TIMEOUT_ISSUE",
  "NORTHSTAR_LIVE_INVALID_OUTPUT_ISSUE",
] as const;

export function managedPiLiveRequested(env: Record<string, string | undefined> = process.env): boolean {
  return env.NORTHSTAR_FULL_LIVE_PI_MANAGED === "1";
}

export function managedPiLiveConfirmed(env: Record<string, string | undefined> = process.env): boolean {
  return env.NORTHSTAR_LIVE_MUTATION_CONFIRMED === "1";
}

export function requireManagedPiLiveEnv(env: Record<string, string | undefined> = process.env): ManagedPiLiveEnv {
  if (!managedPiLiveRequested(env)) throw new Error("Set NORTHSTAR_FULL_LIVE_PI_MANAGED=1");
  if (!managedPiLiveConfirmed(env)) throw new Error("Set NORTHSTAR_LIVE_MUTATION_CONFIRMED=1 after operator confirmation");
  if (env.NORTHSTAR_LIVE_GITHUB_REPO !== "tcci-timmy/northstar-todo") {
    throw new Error("NORTHSTAR_LIVE_GITHUB_REPO must be tcci-timmy/northstar-todo");
  }
  const issueNumbers = issueKeys.map((key) => Number(env[key]));
  if (issueNumbers.some((value) => !Number.isInteger(value) || value <= 0)) {
    throw new Error(`Missing real issue numbers: ${issueKeys.join(", ")}`);
  }
  if (new Set(issueNumbers).size !== issueNumbers.length) {
    throw new Error("The six live issue variables must refer to six distinct approved GitHub issues");
  }
  const configPath = env.NORTHSTAR_CONFIG ?? "/Users/timmy/apps/northstar-todo/.northstar.yaml";
  if (!existsSync(configPath) || !statSync(configPath).isFile()) {
    throw new Error(`NORTHSTAR_CONFIG must point to an existing consumer config file: ${configPath}`);
  }
  return {
    configPath: resolve(configPath),
    repo: "tcci-timmy/northstar-todo",
    parallelIssue: issueNumbers[0],
    correctionIssue: issueNumbers[1],
    restartIssue: issueNumbers[2],
    cancellationIssue: issueNumbers[3],
    timeoutIssue: issueNumbers[4],
    invalidOutputIssue: issueNumbers[5],
  };
}
