#!/usr/bin/env node
import { FakeHostAdapter } from "../adapters/host/fake.ts";
import { FakeDomainDriver } from "../orchestrator/domain-driver.ts";
import { createProductionOrchestratorFromConfig } from "../orchestrator/cycle.ts";
import type { BuiltCliCommand } from "./northstar.ts";
import { buildCliCommand, formatNorthstarHelp, formatNorthstarVersion, formatNorthstarWatchHelp, optionValue, requireOption } from "./northstar.ts";
import { runWatchCommand } from "./watch-command.ts";

export interface ManualOrchestratorCommandTarget {
  intakeIssue(input: { issueNumber: number; title: string; body: string; sourceUrl: string; labels: string[] }): Promise<unknown>;
  startIssue(input: { issueId: string }): Promise<unknown>;
  reconcileIssue(input: { issueId: string }): Promise<unknown>;
  releaseIssue(input: { issueId: string; autoRelease: boolean }): Promise<unknown>;
  inspectIssue(input: { issueId: string }): unknown;
}

export function createManualOrchestratorCommandRunner(options: {
  createOrchestrator(command: BuiltCliCommand): Promise<ManualOrchestratorCommandTarget>;
}) {
  return async (argv: string[]): Promise<unknown> => {
    const command = buildCliCommand(argv);
    const issue = optionValue(command.args, "--issue");
    const dryRun = command.args.includes("--dry-run");

    if (["start", "reconcile", "release", "inspect"].includes(command.command) && !issue) {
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
    if (command.command === "inspect") return orchestrator.inspectIssue({ issueId: issueId(issue) });
    if (command.command === "intake") {
      const issueNumber = Number(issue);
      return await orchestrator.intakeIssue({
        issueNumber,
        title: optionValue(command.args, "--title") ?? `Issue ${issue}`,
        body: optionValue(command.args, "--body") ?? "",
        sourceUrl: optionValue(command.args, "--source-url") ?? `https://github.com/${command.config.github.repo}/issues/${issue}`,
        labels: [optionValue(command.args, "--label") ?? command.config.github.intake.label],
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

  if (argv[0] === "watch") {
    return await runWatchCommand(argv.slice(1));
  }

  if (["intake", "start", "reconcile", "release", "inspect"].includes(argv[0] ?? "")) {
    const runner = createManualOrchestratorCommandRunner({
      createOrchestrator: async (command) =>
        createProductionOrchestratorFromConfig({
          config: command.config,
          host: new FakeHostAdapter(),
          domain: new FakeDomainDriver(),
        }),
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
  return `github:${requireOption(["--issue", issue ?? ""], "--issue")}`;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    process.exitCode = await main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
