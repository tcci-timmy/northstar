import { access } from "node:fs/promises";
import path from "node:path";
import { commandSpec, runCommand as defaultRunCommand } from "./platform.mjs";

const TOKEN_PATTERN = /\b(?:gh[opsu]_[A-Za-z0-9_-]+|github_pat_[A-Za-z0-9_-]+|sk-[A-Za-z0-9_-]+)/g;

export function redactSecrets(value) {
  return String(value ?? "").replace(TOKEN_PATTERN, "[REDACTED]");
}

function commandMessage(result) {
  const detail = result.stderr || result.stdout || result.message || "";
  return redactSecrets(detail.trim());
}

function okCheck(id, message, extra = {}) {
  return { id, status: "ok", message: redactSecrets(message), ...extra };
}

function problemCheck(id, status, message, extra = {}) {
  return { id, status, message: redactSecrets(message), ...extra };
}

async function defaultFileExists(filePath) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function checkImport({ id, specifier, importModule, okMessage, missingMessage }) {
  try {
    await importModule(specifier);
    return okCheck(id, okMessage);
  } catch (error) {
    const suffix = error instanceof Error && error.message ? `: ${error.message}` : "";
    return problemCheck(id, "missing", `${missingMessage}${suffix}`);
  }
}

async function checkCommand({ id, spec, runCommand, okMessage, missingMessage }) {
  const result = await runCommand(commandSpec(spec.command, spec.args));
  if (result.exitCode === 0) {
    const detail = commandMessage(result);
    return okCheck(id, detail ? `${okMessage}: ${detail}` : okMessage);
  }

  const detail = commandMessage(result);
  return problemCheck(id, "missing", detail ? `${missingMessage}: ${detail}` : missingMessage);
}

export async function runDoctor(options = {}) {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const nodeVersion = options.nodeVersion ?? process.version;
  const importModule = options.importModule ?? ((specifier) => import(specifier));
  const runCommand = options.runCommand ?? defaultRunCommand;
  const fileExists = options.fileExists ?? defaultFileExists;
  const northstarRoot = env.NORTHSTAR_ROOT || cwd;
  const packageJsonPath = path.join(northstarRoot, "package.json");
  const checks = [];

  checks.push(okCheck("platform", `${platform}/${arch} node ${nodeVersion}`, {
    platform,
    arch,
    nodeVersion,
  }));

  checks.push(await checkImport({
    id: "node_sqlite",
    specifier: "node:sqlite",
    importModule,
    okMessage: "node:sqlite is available",
    missingMessage: "node:sqlite is unavailable",
  }));

  checks.push(await checkCommand({
    id: "git",
    spec: { command: "git", args: ["--version"] },
    runCommand,
    okMessage: "git is available",
    missingMessage: "git is unavailable",
  }));

  checks.push(await checkCommand({
    id: "gh",
    spec: { command: "gh", args: ["--version"] },
    runCommand,
    okMessage: "gh is available",
    missingMessage: "gh is unavailable",
  }));

  if (env.GITHUB_TOKEN) {
    checks.push(okCheck("github_credential", "GITHUB_TOKEN is set"));
  } else {
    checks.push(problemCheck("github_credential", "missing", "GITHUB_TOKEN is not set", {
      code: "NORTHSTAR_GITHUB_CREDENTIAL_MISSING",
    }));
  }

  if (await fileExists(packageJsonPath)) {
    checks.push(okCheck("northstar_root", `package.json found at ${packageJsonPath}`, { northstarRoot }));
    const result = await runCommand(commandSpec("node", ["--run", "northstar", "--", "--help"]), { cwd: northstarRoot });
    if (result.exitCode === 0) {
      const detail = commandMessage(result);
      checks.push(okCheck("northstar_cli", detail ? `northstar CLI is available: ${detail}` : "northstar CLI is available"));
    } else {
      const detail = commandMessage(result);
      checks.push(problemCheck(
        "northstar_cli",
        "missing",
        detail ? `northstar CLI is unavailable: ${detail}` : "northstar CLI is unavailable",
      ));
    }
  } else {
    checks.push(problemCheck("northstar_root", "missing", `package.json not found at ${packageJsonPath}`, { northstarRoot }));
    checks.push(problemCheck("northstar_cli", "missing", "northstar CLI check requires package.json"));
  }

  checks.push(await checkImport({
    id: "sdk",
    specifier: "@openai/codex-sdk",
    importModule,
    okMessage: "@openai/codex-sdk is available",
    missingMessage: "@openai/codex-sdk is unavailable",
  }));

  const metrics = {
    skill_doctor_platform_reported: 1,
    skill_doctor_node_sqlite_checked: 1,
    skill_doctor_git_gh_checked: 1,
    skill_doctor_northstar_cli_checked: 1,
    skill_doctor_sdk_checked: 1,
  };

  return {
    ready: checks.every((check) => check.status === "ok"),
    checks,
    metrics,
  };
}
