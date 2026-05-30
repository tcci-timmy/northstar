import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig, readBootstrapEnv } from "../../src/config/load-config.ts";
import { ALLOWED_BOOTSTRAP_ENV, validateRuntimeConfig } from "../../src/config/schema.ts";

const testDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(testDir, "../..");
const fixturePath = join(repoRoot, "tests/fixtures/.northstar.yaml");
const srcRoot = join(repoRoot, "src");

test("loads and validates .northstar.yaml fixture", () => {
  const config = loadConfig(fixturePath);

  assert.equal(config.schemaVersion, "1.1");
  assert.equal(config.project.name, "vocab1");
  assert.equal(config.project.root, "/home/timmypai/apps/vocab1");
  assert.equal(config.runtime.dbPath, ".northstar/runtime/control-plane.sqlite3");
  assert.equal(config.runtime.hostAdapter, "opencode");
  assert.equal(config.runtime.developmentCapacity, 1);
  assert.equal(config.runtime.releaseCapacity, 1);
  assert.equal(config.runtime.heartbeatIntervalSeconds, 30);
  assert.equal(config.runtime.leaseTimeoutSeconds, 180);
  assert.equal(config.runtime.childTimeoutSeconds, 7200);
  assert.equal(config.runtime.autoRelease, false);
  assert.equal(config.runtime.sessionScope, "stage_root");
  assert.equal(config.workflow.package, "northstar/workflows/issue-to-pr-release");
  assert.equal(config.workflow.id, "issue_to_pr_release");
  assert.equal(config.workflow.version, "1.0");
  assert.equal(config.workflow.domain, "software_development");
  assert.equal(config.github.repo, "owner/name");
  assert.equal(config.github.intake.enabled, true);
  assert.equal(config.github.intake.label, "northstar:ready");
  assert.equal(config.github.sync.enabled, true);
  assert.deepEqual(config.github.sync.retryBackoffSeconds, [30, 120, 600]);
  assert.equal(config.github.project?.enabled, false);
  assert.equal(config.credentials?.github.tokenEnv, "GITHUB_TOKEN");
  assert.equal(config.credentials?.github.allowGhTokenFallback, true);
  assert.equal(config.credentials?.hostSdk.codex.mode, "sdk_default");
  assert.equal(config.credentials?.hostSdk.opencode.mode, "sdk_default");
  assert.equal(config.git.baseBranch, "main");
  assert.equal(config.git.worktreesDir, ".northstar/runtime/worktrees");
  assert.equal(config.git.syncWorktreeDir, ".northstar/runtime/sync-worktrees/main");
  assert.equal(config.policy.githubSyncBlocksLifecycle, false);
  assert.equal(config.policy.quarantineRequiresOperator, true);
});

test("rejects unknown runtime host adapter", () => {
  assert.throws(
    () => validateRuntimeConfig({
      schema_version: "1.1",
      project: { name: "x", root: "/tmp/x" },
      runtime: {
        db_path: ".northstar/runtime/control-plane.sqlite3",
        host_adapter: "unknown",
        development_capacity: 1,
        release_capacity: 1,
        heartbeat_interval_seconds: 30,
        lease_timeout_seconds: 180,
        child_timeout_seconds: 7200,
        auto_release: false,
        session_scope: "stage_root",
      },
      workflow: { package: "northstar/workflows/issue-to-pr-release", id: "issue_to_pr_release", version: "1.0", domain: "software_development" },
      github: {
        repo: "owner/name",
        intake: { enabled: true, label: "northstar:ready" },
        sync: { enabled: true, retry_backoff_seconds: [30] },
      },
      git: { base_branch: "main", worktrees_dir: ".northstar/runtime/worktrees", sync_worktree_dir: ".northstar/runtime/sync-worktrees/main" },
      policy: { github_sync_blocks_lifecycle: false, quarantine_requires_operator: true },
      credentials: {
        github: { token_env: "GITHUB_TOKEN", allow_gh_token_fallback: true },
        host_sdk: { codex: { mode: "sdk_default" }, opencode: { mode: "sdk_default" } },
      },
    }),
    /runtime.host_adapter must be codex or opencode/,
  );
});

test("rejects missing required config fields with field names", () => {
  assert.throws(
    () => validateRuntimeConfig({}),
    /schema_version|project.name|runtime.db_path|workflow.id/,
  );
});

test("rejects unsupported runtime session scope", () => {
  assert.throws(
    () => validateRuntimeConfig({
      schema_version: "1.0",
      project: { name: "x", root: "/tmp/x" },
      runtime: {
        db_path: ".northstar/runtime/control-plane.sqlite3",
        host_adapter: "opencode",
        development_capacity: 1,
        release_capacity: 1,
        heartbeat_interval_seconds: 30,
        lease_timeout_seconds: 180,
        child_timeout_seconds: 7200,
        auto_release: false,
        session_scope: "workflow_root",
      },
      workflow: { package: "northstar/workflows/issue-to-pr-release", id: "issue_to_pr_release", version: "1.0" },
      github: {
        repo: "owner/name",
        intake: { enabled: true, label: "northstar:ready" },
        sync: { enabled: true, retry_backoff_seconds: [30] },
      },
      git: { base_branch: "main", worktrees_dir: ".northstar/runtime/worktrees", sync_worktree_dir: ".northstar/runtime/sync-worktrees/main" },
      policy: { github_sync_blocks_lifecycle: false, quarantine_requires_operator: true },
    }),
    /runtime.session_scope must be stage_root/,
  );
});

test("reads only bootstrap environment overrides", () => {
  const env = readBootstrapEnv({
    NORTHSTAR_CONFIG: "/tmp/.northstar.yaml",
    NORTHSTAR_PROJECT_ROOT: "/tmp/project",
    NORTHSTAR_DEBUG: "1",
    HOME: "/home/example",
    SECRET_TOKEN: "do-not-read",
  });

  assert.deepEqual(Object.keys(env).sort(), [...ALLOWED_BOOTSTRAP_ENV].sort());
  assert.equal(env.NORTHSTAR_CONFIG, "/tmp/.northstar.yaml");
});

test("runtime source only reads bootstrap env vars directly", async () => {
  const violations = await findProcessEnvViolations(srcRoot);

  assert.deepEqual(violations, []);
});

async function findProcessEnvViolations(root: string): Promise<string[]> {
  const files = await listSourceFiles(root);
  const violations: string[] = [];

  for (const file of files) {
    const content = await readFile(file, "utf8");
    const matches = content.matchAll(/process\.env\.([A-Z0-9_]+)/g);
    for (const match of matches) {
      if (!ALLOWED_BOOTSTRAP_ENV.includes(match[1])) {
        violations.push(`${file}:${match[1]}`);
      }
    }
  }

  return violations;
}

async function listSourceFiles(root: string): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true });
  const files: string[] = [];

  for (const entry of entries) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) {
      files.push(...await listSourceFiles(path));
    } else if (entry.isFile() && path.endsWith(".ts")) {
      files.push(path);
    }
  }

  return files;
}
