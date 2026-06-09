import test from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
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
  assert.match(formatNorthstarHelp(), /northstar quarantine/);
  assert.match(formatNorthstarHelp(), /northstar resume/);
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

test("planning commands are part of the CLI surface", () => {
  for (const command of ["plan-grill", "plan-spec", "plan-implementation", "plan-issues"]) {
    const parsed = runNorthstarCli([command, "--config", configPath]);
    assert.equal(parsed.command, command);
    assert.match(formatNorthstarHelp(), new RegExp(`northstar ${command}`));
  }
});

test("plan-issues apply rewrites dependency placeholders to created GitHub issue numbers", async () => {
  const dir = await mkdtemp(join(tmpdir(), "northstar-plan-issues-apply-"));
  const binDir = join(dir, "bin");
  const ghPath = join(binDir, "gh");
  const logPath = join(dir, "gh.log");
  const statePath = join(dir, "gh-state.json");
  const specPath = join(dir, "spec.md");
  const planPath = join(dir, "plan.md");

  await mkdir(binDir, { recursive: true });
  await writeFile(ghPath, `#!/usr/bin/env node
const fs = require("node:fs");

const args = process.argv.slice(2);
const logPath = process.env.FAKE_GH_LOG;
const statePath = process.env.FAKE_GH_STATE;

function parseArgs(argv) {
  const out = { _: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token.startsWith("--")) {
      const next = argv[index + 1];
      if (next && !next.startsWith("--")) {
        out[token] = next;
        index += 1;
      } else {
        out[token] = true;
      }
    } else {
      out._.push(token);
    }
  }
  return out;
}

function readState() {
  try {
    return JSON.parse(fs.readFileSync(statePath, "utf8"));
  } catch {
    return { next: 700, issues: {} };
  }
}

function writeState(state) {
  fs.writeFileSync(statePath, JSON.stringify(state), "utf8");
}

function log(entry) {
  fs.appendFileSync(logPath, JSON.stringify(entry) + "\\n", "utf8");
}

if (args[0] !== "issue") {
  throw new Error("fake gh supports only issue commands");
}

const state = readState();

if (args[1] === "create") {
  const opts = parseArgs(args.slice(2));
  const issueNumber = state.next;
  state.next += 1;
  const issue = {
    number: issueNumber,
    repo: opts["--repo"],
    title: opts["--title"],
    body: opts["--body"],
    label: opts["--label"] ?? null,
  };
  state.issues[String(issueNumber)] = issue;
  writeState(state);
  log({ command: "issue.create", issueNumber, body: issue.body, label: issue.label });
  process.stdout.write("https://github.com/" + issue.repo + "/issues/" + issueNumber + "\\n");
  process.exit(0);
}

if (args[1] === "edit") {
  const issueNumber = Number(args[2]);
  const opts = parseArgs(args.slice(3));
  const issue = state.issues[String(issueNumber)];
  if (!issue) throw new Error("unknown issue " + issueNumber);
  if (typeof opts["--body"] === "string") issue.body = opts["--body"];
  if (typeof opts["--add-label"] === "string") issue.label = opts["--add-label"];
  state.issues[String(issueNumber)] = issue;
  writeState(state);
  log({ command: "issue.edit", issueNumber, body: opts["--body"], addLabel: opts["--add-label"] });
  process.stdout.write("https://github.com/" + issue.repo + "/issues/" + issueNumber + "\\n");
  process.exit(0);
}

throw new Error("unsupported fake gh issue command: " + args[1]);
`, "utf8");
  await chmod(ghPath, 0o755);
  await writeFile(specPath, [
    "# Dependency Rewrite Spec",
    "",
    "## Objective",
    "Validate apply-mode dependency rewriting.",
    "",
    "## Acceptance Criteria",
    "- Dependencies reference created GitHub issue numbers.",
    "",
    "## Quantitative Metrics",
    "- dependency_markers_rewritten = 1",
    "",
    "## Required Tests",
    "- npm test",
    "",
  ].join("\n"));

  await writeFile(planPath, [
    "# Dependency Rewrite Plan",
    "",
    "## Task 1: Base",
    "",
    "Objective:",
    "- Build base task.",
    "",
    "Scope:",
    "- Implement base task.",
    "",
    "Files:",
    "- Create: src/base.ts",
    "",
    "TDD Steps:",
    "- [ ] Step 1 (RED): failing base test.",
    "",
    "Code Snippets:",
    "- export const baseReady = true;",
    "",
    "Acceptance Criteria:",
    "- Base is complete.",
    "",
    "Quantitative Metrics:",
    "- base_ready = 1",
    "",
    "Required Tests:",
    "- npm test",
    "",
    "## Task 2: Depends on Base",
    "",
    "Depends-On: Task 1",
    "",
    "Objective:",
    "- Build dependent task.",
    "",
    "Scope:",
    "- Implement dependent task.",
    "",
    "Files:",
    "- Create: src/dependent.ts",
    "",
    "TDD Steps:",
    "- [ ] Step 1 (RED): failing dependent test.",
    "",
    "Code Snippets:",
    "- export const dependentReady = true;",
    "",
    "Acceptance Criteria:",
    "- Dependent task references base.",
    "",
    "Quantitative Metrics:",
    "- dependent_ready = 1",
    "",
    "Required Tests:",
    "- npm test",
    "",
  ].join("\n"));

  const originalPath = process.env.PATH;
  const originalFakeLog = process.env.FAKE_GH_LOG;
  const originalFakeState = process.env.FAKE_GH_STATE;
  const output: string[] = [];
  const originalLog = console.log;
  console.log = (value?: unknown) => {
    output.push(String(value ?? ""));
  };

  process.env.PATH = `${binDir}:${originalPath ?? ""}`;
  process.env.FAKE_GH_LOG = logPath;
  process.env.FAKE_GH_STATE = statePath;

  try {
    assert.equal(await main(["plan-issues", "--config", configPath, "--spec", specPath, "--plan", planPath, "--apply", "--confirmed"]), 0);

    const entries = output
      .flatMap((line) => line.split(/\r?\n/))
      .map((line) => line.trim())
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line));

    assert.equal(entries.length >= 1, true);

    const commandLog = (await readFile(logPath, "utf8"))
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line));

    const creates = commandLog.filter((entry) => entry.command === "issue.create");
    assert.equal(creates.length, 2);
    assert.equal(creates.every((entry) => entry.label === null), true);

    const firstIssue = creates[0].issueNumber;
    const secondIssue = creates[1].issueNumber;

    const dependencyRewrite = commandLog.find((entry) => (
      entry.command === "issue.edit"
      && entry.issueNumber === secondIssue
      && typeof entry.body === "string"
      && /Depends-On: #\d+/.test(entry.body)
    ));

    assert.equal(Boolean(dependencyRewrite), true);
    assert.match(dependencyRewrite.body, new RegExp(`Depends-On: #${firstIssue}\\b`));

    const labelEdits = commandLog.filter((entry) => entry.command === "issue.edit" && typeof entry.addLabel === "string");
    assert.equal(labelEdits.length, 2);
    assert.equal(labelEdits.every((entry) => entry.addLabel === "northstar:ready"), true);
  } finally {
    console.log = originalLog;
    process.env.PATH = originalPath;
    if (originalFakeLog === undefined) delete process.env.FAKE_GH_LOG;
    else process.env.FAKE_GH_LOG = originalFakeLog;
    if (originalFakeState === undefined) delete process.env.FAKE_GH_STATE;
    else process.env.FAKE_GH_STATE = originalFakeState;
    await rm(dir, { recursive: true, force: true });
  }
});

test("planning commands read inputs and produce connected artifacts", async () => {
  const dir = await mkdtemp(join(tmpdir(), "northstar-plan-cli-"));
  const briefPath = join(dir, "brief.md");
  const answersPath = join(dir, "answers.md");
  const specPath = join(dir, "spec.md");
  const planPath = join(dir, "plan.md");
  const output: string[] = [];
  const originalLog = console.log;
  console.log = (value?: unknown) => {
    output.push(String(value ?? ""));
  };

  try {
    await writeFile(briefPath, [
      "# Todo Planning Workflow",
      "Build a browser-verified daily planning workflow.",
      "Acceptance Criteria:",
      "- Users can add daily planning tasks.",
      "Quantitative Metrics:",
      "- daily_planning_flow_pass_rate >= 0.95",
      "Required Tests:",
      "- npm test",
    ].join("\n"));
    await writeFile(answersPath, "Browser evidence is required.\n");

    assert.equal(await main(["plan-grill", "--config", configPath, "--brief", briefPath, "--json"]), 0);
    assert.equal(await main(["plan-spec", "--config", configPath, "--brief", briefPath, "--answers", answersPath, "--out", specPath]), 0);
    assert.equal(await main(["plan-implementation", "--config", configPath, "--spec", specPath, "--out", planPath]), 0);
    assert.equal(await main(["plan-issues", "--config", configPath, "--spec", specPath, "--plan", planPath, "--dry-run"]), 0);

    assert.match(output.join("\n"), /planning_grill_questions_generated/);
    assert.match(await readFile(specPath, "utf8"), /# Todo Planning Workflow Design/);
    assert.match(await readFile(planPath, "utf8"), /## Task 1:/);
    assert.match(output.at(-1) ?? "", /"issueDrafts"/);
  } finally {
    console.log = originalLog;
    await rm(dir, { recursive: true, force: true });
  }
});

test("watch help documents daemon e2e safe bounded flags", () => {
  const help = formatNorthstarWatchHelp();

  assert.match(help, /--max-cycles/);
  assert.match(help, /--interval-ms/);
  assert.match(help, /--log-json/);
  assert.match(help, /--log pretty\|json/);
  assert.match(help, /--summary-interval/);
  assert.match(help, /--color auto\|always\|never/);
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
    logFormat: "json",
    color: "auto",
    summaryIntervalSeconds: 30,
  });
  assert.deepEqual(parseWatchOptions(["--log", "pretty", "--summary-interval", "0", "--color", "never"]), {
    configPath: ".northstar.yaml",
    maxCycles: undefined,
    intervalMs: 1000,
    logFormat: "pretty",
    color: "never",
    summaryIntervalSeconds: 0,
  });
});

test("parseWatchOptions returns defaults and rejects invalid numeric bounds", () => {
  assert.deepEqual(parseWatchOptions([]), {
    configPath: ".northstar.yaml",
    maxCycles: undefined,
    intervalMs: 1000,
    logFormat: "pretty",
    color: "auto",
    summaryIntervalSeconds: 30,
  });
  assert.throws(() => parseWatchOptions(["--max-cycles", "-1"]), /--max-cycles/);
  assert.throws(() => parseWatchOptions(["--interval-ms", "1.5"]), /--interval-ms/);
  assert.throws(() => parseWatchOptions(["--summary-interval", "1.5"]), /--summary-interval/);
  assert.throws(() => parseWatchOptions(["--log", "xml"]), /--log must be pretty or json/);
  assert.throws(() => parseWatchOptions(["--color", "sometimes"]), /--color must be auto, always, or never/);
  assert.throws(() => parseWatchOptions(["--bounded"]), /Unknown watch option: --bounded/);
  assert.throws(() => parseWatchOptions(["--config"]), /--config requires a value/);
});
