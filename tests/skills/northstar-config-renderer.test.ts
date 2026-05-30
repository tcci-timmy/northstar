import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import test from "node:test";

const configRendererModule = "../../skills/northstar/scripts/lib/config-renderer.mjs";
const execFileAsync = promisify(execFile);

test("northstar config renderer creates draft content and does not write by default", async () => {
  const { renderNorthstarConfigDraft } = await import(configRendererModule);
  const dir = await mkdtemp(join(tmpdir(), "northstar-config-renderer-"));
  const configPath = join(dir, "northstar.yaml");

  try {
    const draft = await renderNorthstarConfigDraft({
      projectName: "example",
      projectRoot: dir,
      githubRepo: "owner/repo",
      baseBranch: "trunk",
      path: configPath,
    });

    assert.equal(draft.path, configPath);
    assert.match(draft.content, /schema_version: "1\.1"/);
    assert.match(draft.content, /name: example/);
    assert.match(draft.content, new RegExp(`root: "${dir.replaceAll("\\", "\\\\")}"`));
    assert.match(draft.content, /repo: owner\/repo/);
    assert.match(draft.content, /base_branch: trunk/);
    assert.match(draft.content, /auto_release: true/);
    assert.match(draft.content, /enabled: false/);
    assert.match(draft.content, /token_env: GITHUB_TOKEN/);
    assert.match(draft.content, /allow_gh_token_fallback: true/);
    assert.match(draft.content, /codex:\n      mode: sdk_default/);
    assert.match(draft.content, /opencode:\n      mode: sdk_default/);
    assert.match(draft.content, /github_sync_blocks_lifecycle: false/);
    assert.match(draft.content, /quarantine_requires_operator: true/);
    assert.equal(draft.skill_bootstrap_config_draft_created, 1);
    assert.equal(draft.skill_bootstrap_requires_confirmation, 1);
    await assert.rejects(() => access(configPath), { code: "ENOENT" });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("northstar config renderer requires a supplied or discoverable GitHub repo", async () => {
  const { renderConfigFromCwd } = await import(configRendererModule);
  const dir = await mkdtemp(join(tmpdir(), "northstar-config-renderer-no-repo-"));
  const configPath = join(dir, ".northstar.yaml");

  try {
    await assert.rejects(
      () => renderConfigFromCwd({ cwd: dir }),
      /NORTHSTAR_CONFIG_RENDER_GITHUB_REPO_REQUIRED/,
    );

    await assert.rejects(
      () => execFileAsync(process.execPath, [
        resolve("skills/northstar/scripts/render-config.mjs"),
        "--cwd",
        dir,
        "--write",
        "--confirmed",
      ]),
      (error: unknown) => {
        assert.equal(typeof error, "object");
        assert.notEqual(error, null);
        assert.match(String((error as { stderr?: unknown }).stderr), /NORTHSTAR_CONFIG_RENDER_GITHUB_REPO_REQUIRED/);
        return true;
      },
    );
    await assert.rejects(() => access(configPath), { code: "ENOENT" });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("northstar config renderer maybeWriteConfig skips when confirmed false and writes when confirmed true", async () => {
  const { maybeWriteConfig } = await import(configRendererModule);
  const dir = await mkdtemp(join(tmpdir(), "northstar-config-renderer-"));
  const configPath = join(dir, "northstar.yaml");

  try {
    const skipped = await maybeWriteConfig({ path: configPath, content: "skipped", confirmed: false });
    assert.deepEqual(skipped, { path: configPath, wrote: false });
    await assert.rejects(() => access(configPath), { code: "ENOENT" });

    const written = await maybeWriteConfig({ path: configPath, content: "written", confirmed: true });
    assert.deepEqual(written, { path: configPath, wrote: true });
    assert.equal(await readFile(configPath, "utf8"), "written");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("northstar config renderer parseGitHubRemote supports GitHub remotes and ignores non-GitHub remotes", async () => {
  const { parseGitHubRemote } = await import(configRendererModule);

  assert.equal(parseGitHubRemote("https://github.com/owner/repo.git"), "owner/repo");
  assert.equal(parseGitHubRemote("git@github.com:owner/repo.git"), "owner/repo");
  assert.equal(parseGitHubRemote("https://example.com/owner/repo.git"), undefined);
  assert.equal(parseGitHubRemote("git@example.com:owner/repo.git"), undefined);
});
