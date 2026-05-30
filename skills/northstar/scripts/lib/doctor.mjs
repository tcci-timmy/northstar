import { access } from "node:fs/promises";
import path from "node:path";
import { commandSpec, runCommand as defaultRunCommand } from "./platform.mjs";

const TOKEN_PATTERN = /\b(?:gh[opsu]_[A-Za-z0-9_-]+|github_pat_[A-Za-z0-9_-]+|sk-[A-Za-z0-9_-]+)/g;
const SENSITIVE_ENV_KEY_PATTERN = /(?:TOKEN|SECRET|PASSWORD|API_KEY|ACCESS_KEY|PRIVATE_KEY)/i;

function sensitiveEnvValues(env) {
  return Object.entries(env)
    .map(([key, value]) => [key, typeof value === "string" ? value.trim() : value])
    .filter(([key, value]) => SENSITIVE_ENV_KEY_PATTERN.test(key) && typeof value === "string" && value.length >= 4)
    .map(([, value]) => value)
    .sort((left, right) => right.length - left.length);
}

export function redactSecrets(value, knownSecrets = []) {
  let redacted = String(value ?? "").replace(TOKEN_PATTERN, "[REDACTED]");
  for (const secret of knownSecrets) {
    redacted = redacted.replaceAll(secret, "[REDACTED]");
  }
  return redacted;
}

function redactReturnedStrings(value, redact) {
  if (typeof value === "string") {
    return redact(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactReturnedStrings(item, redact));
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, redactReturnedStrings(item, redact)]),
    );
  }
  return value;
}

function commandMessage(result, redact) {
  const detail = result.stderr || result.stdout || result.message || "";
  return redact(detail.trim());
}

function okCheck(id, message, extra = {}, redact = redactSecrets) {
  return { id, status: "ok", message: redact(message), ...extra };
}

function problemCheck(id, status, message, extra = {}, redact = redactSecrets) {
  return { id, status, message: redact(message), ...extra };
}

async function defaultFileExists(filePath) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function checkImport({ id, specifier, importModule, okMessage, missingMessage, redact }) {
  try {
    await importModule(specifier);
    return okCheck(id, okMessage, {}, redact);
  } catch (error) {
    const suffix = error instanceof Error && error.message ? `: ${error.message}` : "";
    return problemCheck(id, "missing", `${missingMessage}${suffix}`, {}, redact);
  }
}

async function checkCommand({ id, spec, runCommand, okMessage, missingMessage, redact }) {
  const result = await runCommand(commandSpec(
    spec.command,
    spec.args,
  ));
  if (result.exitCode === 0) {
    const detail = commandMessage(result, redact);
    return okCheck(id, detail ? `${okMessage}: ${detail}` : okMessage, {}, redact);
  }

  const detail = commandMessage(result, redact);
  return problemCheck(id, "missing", detail ? `${missingMessage}: ${detail}` : missingMessage, {}, redact);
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
  const knownSecrets = sensitiveEnvValues(env);
  const redact = (value) => redactSecrets(value, knownSecrets);
  const checks = [];

  checks.push(okCheck("platform", `${platform}/${arch} node ${nodeVersion}`, {
    platform,
    arch,
    nodeVersion,
  }, redact));

  checks.push(await checkImport({
    id: "node_sqlite",
    specifier: "node:sqlite",
    importModule,
    okMessage: "node:sqlite is available",
    missingMessage: "node:sqlite is unavailable",
    redact,
  }));

  checks.push(await checkCommand({
    id: "git",
    spec: { command: "git", args: ["--version"] },
    runCommand,
    okMessage: "git is available",
    missingMessage: "git is unavailable",
    redact,
  }));

  checks.push(await checkCommand({
    id: "gh",
    spec: { command: "gh", args: ["--version"] },
    runCommand,
    okMessage: "gh is available",
    missingMessage: "gh is unavailable",
    redact,
  }));

  if (typeof env.GITHUB_TOKEN === "string" && env.GITHUB_TOKEN.trim() !== "") {
    checks.push(okCheck("github_credential", "GITHUB_TOKEN is set", {}, redact));
  } else {
    checks.push(problemCheck("github_credential", "missing", "GITHUB_TOKEN is not set", {
      code: "NORTHSTAR_GITHUB_CREDENTIAL_MISSING",
    }, redact));
  }

  if (await fileExists(packageJsonPath)) {
    checks.push(okCheck("northstar_root", `package.json found at ${packageJsonPath}`, { northstarRoot }, redact));
    const result = await runCommand(commandSpec(
      "node",
      ["--run", "northstar", "--", "--help"],
    ), { cwd: northstarRoot });
    if (result.exitCode === 0) {
      const detail = commandMessage(result, redact);
      checks.push(okCheck("northstar_cli", detail ? `northstar CLI is available: ${detail}` : "northstar CLI is available", {}, redact));
    } else {
      const detail = commandMessage(result, redact);
      checks.push(problemCheck(
        "northstar_cli",
        "missing",
        detail ? `northstar CLI is unavailable: ${detail}` : "northstar CLI is unavailable",
        {},
        redact,
      ));
    }
  } else {
    checks.push(problemCheck("northstar_root", "missing", `package.json not found at ${packageJsonPath}`, { northstarRoot }, redact));
    checks.push(problemCheck("northstar_cli", "missing", "northstar CLI check requires package.json", {}, redact));
  }

  checks.push(await checkImport({
    id: "sdk",
    specifier: "@openai/codex-sdk",
    importModule,
    okMessage: "@openai/codex-sdk is available",
    missingMessage: "@openai/codex-sdk is unavailable",
    redact,
  }));

  const metrics = {
    skill_doctor_platform_reported: 1,
    skill_doctor_node_sqlite_checked: 1,
    skill_doctor_git_gh_checked: 1,
    skill_doctor_northstar_cli_checked: 1,
    skill_doctor_sdk_checked: 1,
  };

  return redactReturnedStrings({
    ready: checks.every((check) => check.status === "ok"),
    checks,
    metrics,
  }, redact);
}
