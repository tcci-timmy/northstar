import assert from "node:assert/strict";
import test from "node:test";

const doctorLib = "../../skills/northstar/scripts/lib/doctor.mjs";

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
