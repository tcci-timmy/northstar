#!/usr/bin/env node
import { buildCliCommand, formatNorthstarHelp, formatNorthstarVersion, formatNorthstarWatchHelp } from "./northstar.ts";
import { runWatchCommand } from "./watch-command.ts";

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

  const command = buildCliCommand(argv);
  console.log(JSON.stringify(command.engineCommand));
  return 0;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    process.exitCode = await main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
