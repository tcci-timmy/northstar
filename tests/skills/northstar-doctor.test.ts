import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { promisify } from "node:util";

const doctorLib = "../../skills/northstar/scripts/lib/doctor.mjs";
const doctorWrapper = resolve("skills/northstar/scripts/doctor.mjs");
const execFileAsync = promisify(execFile);

type CommandSpec = { command: string; args?: string[] };

function byId(result: { checks: Array<{ id: string }> }, id: string) {
  const check = result.checks.find((item) => item.id === id);
  assert.ok(check, `missing check ${id}`);
  return check;
}

test("northstar skill doctor reports platform, node sqlite, git, gh, northstar CLI, and sdk checks", async () => {
  const { runDoctor } = await import(doctorLib);
  const commands: Array<{ spec: CommandSpec; cwd?: string }> = [];

  const result = await runDoctor({
    cwd: "/repo",
    env: { GITHUB_TOKEN: "ghp_secret-token" },
    platform: "linux",
    arch: "x64",
    nodeVersion: "v24.0.0",
    importModule: async (specifier: string) => {
      assert.ok(["node:sqlite", "@openai/codex-sdk"].includes(specifier));
      return {};
    },
    fileExists: async (path: string) => path === "/repo/package.json",
    runCommand: async (spec: CommandSpec, options: { cwd?: string } = {}) => {
      commands.push({ spec, cwd: options.cwd });
      return { exitCode: 0, stdout: `${spec.command} ok`, stderr: "" };
    },
  });

  assert.deepEqual(
    result.checks.map((check: { id: string }) => check.id),
    ["platform", "node_sqlite", "git", "gh", "github_credential", "northstar_root", "northstar_cli", "sdk"],
  );
  assert.equal(byId(result, "platform").status, "ok");
  assert.equal(byId(result, "node_sqlite").status, "ok");
  assert.equal(byId(result, "git").status, "ok");
  assert.equal(byId(result, "gh").status, "ok");
  assert.equal(byId(result, "northstar_cli").status, "ok");
  assert.equal(byId(result, "sdk").status, "ok");
  assert.deepEqual(commands.map(({ spec }) => [spec.command, spec.args]), [
    ["git", ["--version"]],
    ["gh", ["--version"]],
    ["node", ["--run", "northstar", "--", "--help"]],
  ]);
  assert.equal(commands[2].cwd, "/repo");
  assert.deepEqual(result.metrics, {
    skill_doctor_platform_reported: 1,
    skill_doctor_node_sqlite_checked: 1,
    skill_doctor_git_gh_checked: 1,
    skill_doctor_northstar_cli_checked: 1,
    skill_doctor_sdk_checked: 1,
  });
});

test("northstar skill doctor checks github credential ok when GITHUB_TOKEN is present", async () => {
  const { runDoctor } = await import(doctorLib);

  const result = await runDoctor({
    env: { GITHUB_TOKEN: "github_pat_secret-value" },
    importModule: async () => ({}),
    fileExists: async () => false,
    runCommand: async () => ({ exitCode: 0, stdout: "ok", stderr: "" }),
  });

  const credential = byId(result, "github_credential");
  assert.equal(credential.status, "ok");
  assert.match(credential.message, /GITHUB_TOKEN is set/);
  assert.doesNotMatch(JSON.stringify(result), /github_pat_secret-value/);
});

test("northstar skill doctor redacts secrets and reports missing GitHub credential when absent", async () => {
  const { runDoctor } = await import(doctorLib);

  const result = await runDoctor({
    env: { NORTHSTAR_ROOT: "/repo" },
    importModule: async (specifier: string) => {
      if (specifier === "node:sqlite") {
        throw new Error("sqlite unavailable sk-secret");
      }
      throw new Error("sdk unavailable github_pat_secret");
    },
    fileExists: async () => true,
    runCommand: async (spec: CommandSpec) => ({
      exitCode: 1,
      stdout: "",
      stderr: `${spec.command} failed ghp_secret gho_secret ghu_secret ghs_secret github_pat_secret sk-secret`,
    }),
  });

  assert.equal(byId(result, "github_credential").status, "missing");
  assert.equal(byId(result, "github_credential").code, "NORTHSTAR_GITHUB_CREDENTIAL_MISSING");
  assert.match(byId(result, "github_credential").message, /GITHUB_TOKEN is not set/);
  assert.doesNotMatch(JSON.stringify(result), /ghp_secret|gho_secret|ghu_secret|ghs_secret|github_pat_secret|sk-secret/);
  assert.match(JSON.stringify(result), /\[REDACTED\]/);
});

test("northstar skill doctor redacts known sensitive env values even when not token-shaped", async () => {
  const { runDoctor } = await import(doctorLib);

  const result = await runDoctor({
    env: { GITHUB_TOKEN: "LEAK", NORTHSTAR_ROOT: "/repo/LEAK" },
    importModule: async (specifier: string) => {
      throw new Error(`${specifier} echoed LEAK`);
    },
    fileExists: async () => true,
    runCommand: async (spec: CommandSpec) => ({
      exitCode: 1,
      stdout: "",
      stderr: `${spec.command} echoed LEAK`,
    }),
  });

  assert.doesNotMatch(JSON.stringify(result), /LEAK/);
  assert.match(JSON.stringify(result), /\[REDACTED\]/);
  assert.equal(byId(result, "northstar_root").northstarRoot, "/repo/[REDACTED]");
});

test("northstar skill doctor treats blank GitHub token as missing", async () => {
  const { runDoctor } = await import(doctorLib);

  const result = await runDoctor({
    env: { GITHUB_TOKEN: "   " },
    importModule: async () => ({}),
    fileExists: async () => false,
    runCommand: async () => ({ exitCode: 0, stdout: "ok", stderr: "" }),
  });

  const credential = byId(result, "github_credential");
  assert.equal(credential.status, "missing");
  assert.equal(credential.code, "NORTHSTAR_GITHUB_CREDENTIAL_MISSING");
});

test("northstar skill doctor wrapper accepts --json and exits zero without require-ready", async () => {
  const dir = await mkdtemp(join(tmpdir(), "northstar-doctor-json-"));

  try {
    const { stdout } = await execFileAsync(process.execPath, [doctorWrapper, "--json"], {
      env: isolatedDoctorEnv(dir),
    });

    const result = JSON.parse(stdout);
    assert.equal(typeof result.ready, "boolean");
    assert.ok(Array.isArray(result.checks));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("northstar skill doctor wrapper exits nonzero for unknown arguments", async () => {
  await assert.rejects(
    () => execFileAsync(process.execPath, [doctorWrapper, "--wat"], {
      env: isolatedDoctorEnv(tmpdir()),
    }),
    (error: unknown) => {
      assert.equal(typeof error, "object");
      assert.notEqual(error, null);
      assert.match(String((error as { stderr?: unknown }).stderr), /Unknown argument: --wat/);
      return true;
    },
  );
});

test("northstar skill doctor wrapper redacts token-shaped unknown arguments", async () => {
  await assert.rejects(
    () => execFileAsync(process.execPath, [doctorWrapper, "ghp_secretToken123"], {
      env: isolatedDoctorEnv(tmpdir()),
    }),
    (error: unknown) => {
      assert.equal(typeof error, "object");
      assert.notEqual(error, null);
      const stderr = String((error as { stderr?: unknown }).stderr);
      assert.doesNotMatch(stderr, /ghp_secretToken123/);
      return true;
    },
  );
});

test("northstar skill doctor wrapper exits nonzero with --require-ready when checks include errors", async () => {
  const dir = await mkdtemp(join(tmpdir(), "northstar-doctor-require-ready-"));

  try {
    await assert.rejects(
      () => execFileAsync(process.execPath, [doctorWrapper, "--require-ready"], {
        env: isolatedDoctorEnv(dir),
      }),
      (error: unknown) => {
        assert.equal(typeof error, "object");
        assert.notEqual(error, null);
        const result = JSON.parse(String((error as { stdout?: unknown }).stdout));
        assert.equal(result.ready, false);
        assert.ok(result.checks.some((check: { status: string }) => check.status !== "ok"));
        return true;
      },
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

function isolatedDoctorEnv(northstarRoot: string): NodeJS.ProcessEnv {
  return {
    HOME: northstarRoot,
    NORTHSTAR_ROOT: northstarRoot,
    PATH: process.env.PATH ?? "",
    TMPDIR: tmpdir(),
    USERPROFILE: northstarRoot,
  };
}
