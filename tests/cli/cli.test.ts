import test from "node:test";
import assert from "node:assert/strict";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { main } from "../../src/cli/entrypoint.ts";
import { parseWatchOptions } from "../../src/cli/watch-command.ts";
import { buildCliCommand, CLI_COMMANDS, formatNorthstarHelp, formatNorthstarWatchHelp, runNorthstarCli } from "../../src/cli/northstar.ts";

const testDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(testDir, "../..");
const configPath = join(repoRoot, "tests/fixtures/.northstar.yaml");

test("all required CLI commands load config and build engine commands", () => {
  for (const command of CLI_COMMANDS) {
    const built = buildCliCommand([command, "--config", configPath]);

    assert.equal(built.command, command);
    assert.equal(built.config.workflow.id, "issue_to_pr_release");
    assert.equal(built.engineCommand.type, command);
    assert.equal(built.engineCommand.configPath, configPath);
  }
});

test("repair-runtime accepts project-root override without arbitrary env reads", () => {
  const built = buildCliCommand([
    "repair-runtime",
    "--config",
    configPath,
    "--project-root",
    "/tmp/consumer",
  ]);

  assert.equal(built.config.project.root, "/tmp/consumer");
  assert.equal(built.engineCommand.type, "repair-runtime");
  assert.equal(built.engineCommand.bootstrap.projectRootOverride, "/tmp/consumer");
});

test("project-root override is carried as bootstrap metadata without mutating argv", () => {
  const built = buildCliCommand([
    "start",
    "--config",
    configPath,
    "--project-root",
    "/tmp/start-root",
  ]);

  assert.equal(built.config.project.root, "/tmp/start-root");
  assert.deepEqual(built.engineCommand.bootstrap, {
    configPath,
    projectRootOverride: "/tmp/start-root",
  });
  assert.deepEqual(built.engineCommand.args, ["--config", configPath, "--project-root", "/tmp/start-root"]);
});

test("runNorthstarCli rejects unknown commands", () => {
  assert.throws(() => runNorthstarCli(["unknown"]), /Unknown northstar command/);
});

test("northstar help lists command surface", () => {
  assert.match(formatNorthstarHelp(), /northstar init/);
  assert.match(formatNorthstarHelp(), /northstar retry-sync/);
});

test("executable entrypoint prints help without loading project config", async () => {
  const output: string[] = [];
  const originalLog = console.log;
  console.log = (value?: unknown) => {
    output.push(String(value ?? ""));
  };
  try {
    assert.equal(await main(["--help"]), 0);
  } finally {
    console.log = originalLog;
  }

  assert.match(output.join("\n"), /northstar init/);
  assert.match(output.join("\n"), /northstar retry-sync/);
});

test("executable entrypoint supports alternate help and version aliases", async () => {
  const output: string[] = [];
  const originalLog = console.log;
  console.log = (value?: unknown) => {
    output.push(String(value ?? ""));
  };
  try {
    assert.equal(await main([]), 0);
    assert.equal(await main(["-h"]), 0);
    assert.equal(await main(["help"]), 0);
    assert.equal(await main(["-v"]), 0);
    assert.equal(await main(["watch", "-h"]), 0);
  } finally {
    console.log = originalLog;
  }

  const text = output.join("\n");
  assert.match(text, /northstar init/);
  assert.match(text, /0\.1\.0/);
  assert.match(text, /--max-cycles/);
});

test("executable entrypoint prints engine command JSON and reports unknown commands", async () => {
  const output: string[] = [];
  const errors: string[] = [];
  const originalLog = console.log;
  const originalError = console.error;
  console.log = (value?: unknown) => {
    output.push(String(value ?? ""));
  };
  console.error = (value?: unknown) => {
    errors.push(String(value ?? ""));
  };
  try {
    assert.equal(await main(["init", "--config", configPath]), 0);
    assert.equal(await main(["unknown"]), 1);
  } finally {
    console.log = originalLog;
    console.error = originalError;
  }

  assert.match(output.join("\n"), /"type":"init"/);
  assert.match(errors.join("\n"), /Unknown northstar command/);
});

test("watch command is part of the CLI surface", () => {
  const parsed = runNorthstarCli(["watch"]);
  assert.equal(parsed.command, "watch");
  assert.match(formatNorthstarHelp(), /northstar watch/);
});

test("watch help documents daemon e2e safe bounded flags", () => {
  const help = formatNorthstarWatchHelp();

  assert.match(help, /--max-cycles/);
  assert.match(help, /--interval-ms/);
  assert.match(help, /--log-json/);
});

test("manual command help prints without loading project config", async () => {
  const output: string[] = [];
  const originalLog = console.log;
  console.log = (value?: unknown) => {
    output.push(String(value ?? ""));
  };
  try {
    assert.equal(await main(["inspect", "--help"]), 0);
  } finally {
    console.log = originalLog;
  }

  assert.match(output.join("\n"), /northstar inspect/);
  assert.match(output.join("\n"), /northstar release/);
});

test("watch command parses bounded daemon options", () => {
  const parsed = runNorthstarCli(["watch", "--max-cycles", "5", "--interval-ms", "50", "--log-json"]);

  assert.equal(parsed.command, "watch");
  assert.deepEqual(parsed.args, ["--max-cycles", "5", "--interval-ms", "50", "--log-json"]);
});

test("parseWatchOptions returns bounded daemon options", () => {
  assert.deepEqual(parseWatchOptions(["--config", "tmp/.northstar.yaml", "--max-cycles", "5", "--interval-ms", "50", "--log-json"]), {
    configPath: "tmp/.northstar.yaml",
    maxCycles: 5,
    intervalMs: 50,
    logJson: true,
  });
});

test("parseWatchOptions returns defaults and rejects invalid numeric bounds", () => {
  assert.deepEqual(parseWatchOptions([]), {
    configPath: ".northstar.yaml",
    maxCycles: undefined,
    intervalMs: 1000,
    logJson: false,
  });
  assert.throws(() => parseWatchOptions(["--max-cycles", "-1"]), /--max-cycles/);
  assert.throws(() => parseWatchOptions(["--interval-ms", "1.5"]), /--interval-ms/);
});
