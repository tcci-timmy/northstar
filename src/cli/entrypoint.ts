#!/usr/bin/env node
import { createProductionOrchestratorFromDefaultFactory } from "../orchestrator/production-factory.ts";
import type { ReconcileIssueResult } from "../orchestrator/cycle.ts";
import type { GitHubReadyIssue } from "../adapters/github/issues.ts";
import type { BuiltCliCommand } from "./northstar.ts";
import { buildCliCommand, formatNorthstarHelp, formatNorthstarVersion, formatNorthstarWatchHelp, optionValue, requireOption } from "./northstar.ts";
import { isPlanningCommand, runPlanningCommand } from "./planning-command.ts";
import { runWatchCommand } from "./watch-command.ts";

export interface ManualOrchestratorCommandTarget {
  intakeIssue(input: { issueNumber: number; title: string; body: string; sourceUrl: string; labels: string[] }): Promise<unknown>;
  startIssue(input: { issueId: string }): Promise<unknown>;
  reconcileIssue(input: { issueId: string }): Promise<ReconcileIssueResult>;
  releaseIssue(input: { issueId: string; autoRelease: boolean }): Promise<unknown>;
  repairRuntime(input: { issueId?: string }): Promise<unknown>;
  quarantineIssue(input: { issueId: string; reason: string }): Promise<unknown>;
  resumeIssue(input: { issueId: string; reason: string; targetLifecycle: "ready" | "running" }): Promise<unknown>;
  retrySyncIssue(input: { issueId: string }): Promise<unknown>;
  inspectIssue(input: { issueId: string }): unknown;
}

export function createManualOrchestratorCommandRunner(options: {
  createOrchestrator(command: BuiltCliCommand): Promise<ManualOrchestratorCommandTarget>;
  readIssue?: (issueNumber: number, command: BuiltCliCommand) => Promise<GitHubReadyIssue>;
}) {
  return async (argv: string[]): Promise<unknown> => {
    const command = buildCliCommand(argv);
    const issue = optionValue(command.args, "--issue");
    const dryRun = command.args.includes("--dry-run");

    if (["start", "reconcile", "release", "retry-sync", "quarantine", "resume", "inspect"].includes(command.command) && !issue) {
      throw new Error("--issue is required");
    }
    if (command.command === "intake" && !issue && !optionValue(command.args, "--label")) {
      throw new Error("intake requires --issue or --label");
    }
    if (dryRun) return { type: command.command, issue };

    const orchestrator = await options.createOrchestrator(command);
    if (command.command === "start") return await orchestrator.startIssue({ issueId: issueId(issue) });
    if (command.command === "reconcile") return await orchestrator.reconcileIssue({ issueId: issueId(issue) });
    if (command.command === "release") return await orchestrator.releaseIssue({ issueId: issueId(issue), autoRelease: command.config.runtime.autoRelease });
    if (command.command === "repair-runtime") return await orchestrator.repairRuntime({ issueId: issue ? issueId(issue) : undefined });
    if (command.command === "quarantine") {
      return await orchestrator.quarantineIssue({
        issueId: issueId(issue),
        reason: requireOption(command.args, "--reason"),
      });
    }
    if (command.command === "resume") {
      return await orchestrator.resumeIssue({
        issueId: issueId(issue),
        reason: requireOption(command.args, "--reason"),
        targetLifecycle: resumeTarget(optionValue(command.args, "--to")),
      });
    }
    if (command.command === "retry-sync") return await orchestrator.retrySyncIssue({ issueId: issueId(issue) });
    if (command.command === "inspect") return orchestrator.inspectIssue({ issueId: issueId(issue) });
    if (command.command === "intake") {
      const issueNumber = Number(issue);
      const githubIssue = issue && Number.isFinite(issueNumber)
        ? await options.readIssue?.(issueNumber, command)
        : undefined;
      return await orchestrator.intakeIssue({
        issueNumber,
        title: githubIssue?.title ?? optionValue(command.args, "--title") ?? `Issue ${issue}`,
        body: githubIssue?.body ?? optionValue(command.args, "--body") ?? "",
        sourceUrl: githubIssue?.sourceUrl ?? optionValue(command.args, "--source-url") ?? `https://github.com/${command.config.github.repo}/issues/${issue}`,
        labels: githubIssue?.labels ?? [optionValue(command.args, "--label") ?? command.config.github.intake.label],
      });
    }
    return command.engineCommand;
  };
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  if (argv.length === 0 || argv[0] === "--help" || argv[0] === "-h" || argv[0] === "help") {
    console.log(formatNorthstarHelp());
    return 0;
  }

  if (argv[0] === "--version" || argv[0] === "-v") {
    console.log(formatNorthstarVersion());
    return 0;
  }

  if (argv[0] === "watch" && (argv[1] === "--help" || argv[1] === "-h")) {
    console.log(formatNorthstarWatchHelp());
    return 0;
  }

  if (isPlanningCommand(argv[0]) && (argv[1] === "--help" || argv[1] === "-h")) {
    console.log(formatNorthstarHelp());
    return 0;
  }

  if (["intake", "start", "reconcile", "release", "repair-runtime", "retry-sync", "quarantine", "resume", "inspect"].includes(argv[0] ?? "") && (argv[1] === "--help" || argv[1] === "-h")) {
    console.log(formatNorthstarHelp());
    return 0;
  }

  if (argv[0] === "watch") {
    return await runWatchCommand(argv.slice(1));
  }

  if (isPlanningCommand(argv[0])) {
    try {
      const result = await runPlanningCommand(argv);
      console.log(JSON.stringify(result));
      return 0;
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      return 1;
    }
  }

  if (["intake", "start", "reconcile", "release", "repair-runtime", "retry-sync", "quarantine", "resume", "inspect"].includes(argv[0] ?? "")) {
    let builtPromise: ReturnType<typeof createProductionOrchestratorFromDefaultFactory> | undefined;
    const builtFor = (command: BuiltCliCommand) => {
      builtPromise ??= createProductionOrchestratorFromDefaultFactory({
        config: command.config,
        usage: "cli",
      });
      return builtPromise;
    };
    const runner = createManualOrchestratorCommandRunner({
      createOrchestrator: async (command) => (await builtFor(command)).orchestrator,
      readIssue: async (issueNumber, command) => await (await builtFor(command)).dependencies.issueIntake.readIssue(issueNumber),
    });
    try {
      const result = await runner(argv);
      console.log(JSON.stringify(result));
      return 0;
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      return 1;
    }
  }

  try {
    const command = buildCliCommand(argv);
    console.log(JSON.stringify(command.engineCommand));
    return 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

function issueId(issue: string | undefined): string {
  const value = requireOption(["--issue", issue ?? ""], "--issue").trim();
  return value.startsWith("github:") ? value : `github:${value}`;
}

function resumeTarget(value: string | undefined): "ready" | "running" {
  if (value === undefined || value === "ready") return "ready";
  if (value === "running") return "running";
  throw new Error("--to must be ready or running");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    process.exitCode = await main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
