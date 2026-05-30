import { execFile } from "node:child_process";
import { cp, mkdtemp, rename, rm } from "node:fs/promises";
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
      const normalizedStderr = stderr || (error ? error.message : "");
      const result = { exitCode: code, stdout, stderr: normalizedStderr };

      if (error) {
        result.message = error.message;
        if (typeof error.code === "string") {
          result.errorCode = error.code;
        }
        if (error.signal) {
          result.signal = error.signal;
        }
        if (error.killed && error.signal) {
          result.timedOut = true;
        }
      }

      resolve(result);
    });
  });
}

export async function copyDirectoryOverwrite(source, target) {
  const parent = path.dirname(target);
  const name = path.basename(target);
  let replacement = await mkdtemp(path.join(parent, `.${name}.tmp-`));

  try {
    await cp(source, replacement, {
      recursive: true,
      force: true,
      errorOnExist: false,
      dereference: false,
    });
    await rm(target, { recursive: true, force: true });
    await rename(replacement, target);
    replacement = undefined;
  } finally {
    if (replacement) {
      await rm(replacement, { recursive: true, force: true });
    }
  }
}

export function isWindowsPlatform(platform = process.platform) {
  return platform === "win32";
}
