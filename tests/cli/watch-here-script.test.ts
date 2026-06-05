import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { buildWatchHereCommand, runWatchHere } from "../../scripts/lib/watch-here.mjs";

test("watch-here builds a northstar watch command from the consumer repo root", async () => {
  const dir = await mkdtemp(join(tmpdir(), "northstar-watch-here-"));
  try {
    const consumer = join(dir, "consumer");
    const nested = join(consumer, "packages/app");
    const northstarRoot = join(dir, "northstar");
    await mkdir(nested, { recursive: true });
    await mkdir(northstarRoot, { recursive: true });
    await writeFile(join(consumer, ".northstar.yaml"), "schema_version: \"1.1\"\n", "utf8");

    const command = buildWatchHereCommand({
      cwd: nested,
      checkConfig: true,
      runGit: () => consumer,
      env: {
        NORTHSTAR_ROOT: northstarRoot,
        NORTHSTAR_NODE: "/usr/bin/node",
      },
    });

    assert.equal(command.cwd, northstarRoot);
    assert.equal(command.consumerRoot, consumer);
    assert.equal(command.configPath, join(consumer, ".northstar.yaml"));
    assert.deepEqual(command.argv, [
      "/usr/bin/node",
      "--run",
      "northstar",
      "--",
      "watch",
      "--config",
      join(consumer, ".northstar.yaml"),
      "--interval-ms",
      "5000",
      "--log",
      "pretty",
      "--summary-interval",
      "30",
      "--color",
      "auto",
    ]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("watch-here accepts explicit config and watch formatting overrides", () => {
  const command = buildWatchHereCommand({
    cwd: "/repo/consumer",
    checkConfig: false,
    runGit: () => "",
    env: {
      NORTHSTAR_ROOT: "/repo/northstar",
      NORTHSTAR_CONFIG: "/tmp/project/.northstar.yaml",
      NORTHSTAR_WATCH_INTERVAL_MS: "7500",
      NORTHSTAR_WATCH_LOG: "json",
      NORTHSTAR_WATCH_SUMMARY_INTERVAL: "0",
      NORTHSTAR_WATCH_COLOR: "never",
    },
  });

  assert.deepEqual(command.argv.slice(4), [
    "watch",
    "--config",
    "/tmp/project/.northstar.yaml",
    "--interval-ms",
    "7500",
    "--log",
    "json",
    "--summary-interval",
    "0",
    "--color",
    "never",
  ]);
});

test("watch-here run delegates to spawn with inherited stdio", () => {
  const calls: unknown[] = [];
  const result = runWatchHere({
    cwd: "/repo/consumer",
    checkConfig: false,
    runGit: () => "/repo/consumer",
    env: {
      NORTHSTAR_ROOT: "/repo/northstar",
      NORTHSTAR_NODE: "/node",
    },
    spawn: (...args: unknown[]) => {
      calls.push(args);
      return { status: 0 };
    },
  });

  assert.equal(result.status, 0);
  assert.deepEqual(calls, [[
    "/node",
    [
      "--run",
      "northstar",
      "--",
      "watch",
      "--config",
      "/repo/consumer/.northstar.yaml",
      "--interval-ms",
      "5000",
      "--log",
      "pretty",
      "--summary-interval",
      "30",
      "--color",
      "auto",
    ],
    {
      cwd: "/repo/northstar",
      stdio: "inherit",
      env: {
        NORTHSTAR_ROOT: "/repo/northstar",
        NORTHSTAR_NODE: "/node",
      },
    },
  ]]);
});

test("watch-here provides linux and windows wrapper scripts", async () => {
  const repoRoot = join(import.meta.dirname, "../..");
  const linux = await readFile(join(repoRoot, "scripts/northstar-watch-here.sh"), "utf8");
  const windows = await readFile(join(repoRoot, "scripts/northstar-watch-here.ps1"), "utf8");

  assert.match(linux, /northstar-watch-here\.mjs/);
  assert.match(linux, /exec node/);
  assert.match(windows, /northstar-watch-here\.mjs/);
  assert.match(windows, /NORTHSTAR_NODE/);
});
