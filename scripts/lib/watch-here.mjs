import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const defaultNorthstarRoot = resolve(scriptDir, "../..");

export function buildWatchHereCommand(input = {}) {
  const env = input.env ?? process.env;
  const cwd = resolve(input.cwd ?? process.cwd());
  const northstarRoot = resolve(env.NORTHSTAR_ROOT ?? defaultNorthstarRoot);
  const consumerRoot = resolve(env.NORTHSTAR_CONSUMER_ROOT ?? findConsumerRoot(cwd, input.runGit ?? runGitRevParse));
  const configPath = resolve(env.NORTHSTAR_CONFIG ?? `${consumerRoot}/.northstar.yaml`);
  const nodeBin = env.NORTHSTAR_NODE ?? process.execPath;

  if (input.checkConfig !== false && !existsSync(configPath)) {
    throw new Error(`NORTHSTAR_CONFIG_MISSING: ${configPath}`);
  }

  return {
    cwd: northstarRoot,
    argv: [
      nodeBin,
      "--run",
      "northstar",
      "--",
      "watch",
      "--config",
      configPath,
      "--interval-ms",
      env.NORTHSTAR_WATCH_INTERVAL_MS ?? "5000",
      "--log",
      env.NORTHSTAR_WATCH_LOG ?? "pretty",
      "--summary-interval",
      env.NORTHSTAR_WATCH_SUMMARY_INTERVAL ?? "30",
      "--color",
      env.NORTHSTAR_WATCH_COLOR ?? "auto",
    ],
    northstarRoot,
    consumerRoot,
    configPath,
  };
}

export function runWatchHere(input = {}) {
  const command = buildWatchHereCommand(input);
  const spawn = input.spawn ?? spawnSync;
  return spawn(command.argv[0], command.argv.slice(1), {
    cwd: command.cwd,
    stdio: "inherit",
    env: input.env ?? process.env,
  });
}

function findConsumerRoot(cwd, runGit) {
  const gitRoot = runGit(cwd);
  return gitRoot || cwd;
}

function runGitRevParse(cwd) {
  const result = spawnSync("git", ["rev-parse", "--show-toplevel"], {
    cwd,
    encoding: "utf8",
  });
  return result.status === 0 ? result.stdout.trim() : "";
}
