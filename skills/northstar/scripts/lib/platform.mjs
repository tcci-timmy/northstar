import { execFile } from "node:child_process";
import { cp, rm } from "node:fs/promises";
import path from "node:path";

export function globalSkillDirForHome({ platform = process.platform, home }) {
  const adapter = platform === "win32" ? path.win32 : path.posix;
  return adapter.join(home, ".codex", "skills", "northstar");
}

export function commandSpec(command, args = []) {
  const parts = [command, ...args];
  const invalid = parts.find((part) => /&&|\|\||;/.test(String(part)));
  if (invalid) {
    throw new Error(`NORTHSTAR_SKILL_SHELL_CHAIN: ${invalid}`);
  }
  return { command, args };
}

export function runCommand(spec, options = {}) {
  commandSpec(spec.command, spec.args ?? []);
  return new Promise((resolve) => {
    execFile(spec.command, spec.args ?? [], {
      cwd: options.cwd,
      env: options.env,
      encoding: "utf8",
      timeout: options.timeoutMs ?? 30_000,
      maxBuffer: options.maxBuffer ?? 1024 * 1024,
    }, (error, stdout, stderr) => {
      const code = typeof error?.code === "number" ? error.code : error ? 1 : 0;
      resolve({ exitCode: code, stdout, stderr });
    });
  });
}

export async function copyDirectoryOverwrite(source, target) {
  await rm(target, { recursive: true, force: true });
  await cp(source, target, {
    recursive: true,
    force: true,
    errorOnExist: false,
    dereference: false,
  });
}

export function isWindowsPlatform(platform = process.platform) {
  return platform === "win32";
}
