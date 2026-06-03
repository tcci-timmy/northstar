import assert from "node:assert/strict";
import { test } from "node:test";
import { resolve } from "node:path";

import { loadConfig } from "../../src/config/load-config.ts";
import {
  createProductionDependencies,
  resolveProductionStorePath,
} from "../../src/orchestrator/production-dependencies.ts";
import type { RuntimeConfig } from "../../src/config/schema.ts";
import type { SoftwareDevWorker } from "../../src/orchestrator/software-dev-driver.ts";
import { loadWorkflow } from "../../src/types/workflow.ts";

test("default production factory creates real dependency composition", async () => {
  const created = await createProductionDependencies({
    config: fixtureConfig({
      projectRoot: "/repo",
      repo: "owner/repo",
      hostAdapter: "codex",
    }),
    usage: "cli",
    env: { GITHUB_TOKEN: "ghp_token" },
    runCommand: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
    fetch: async () => jsonResponse([]),
    sdkWorkers: {
      codex: () => fakeWorker("codex"),
      opencode: () => fakeWorker("opencode"),
      pi: () => fakeWorker("pi"),
    },
  });

  assert.equal(created.metrics.production_cli_real_dependency_factory, 1);
  assert.equal(created.metrics.production_default_unconfigured_dependencies, 0);
  assert.ok(created.host);
  assert.ok(created.registry);
  assert.ok(created.issueIntake);
});

test("production factory writes runtime state under consumer root", () => {
  const result = resolveProductionStorePath({
    projectRoot: "/consumer",
    dbPath: ".northstar/runtime/control-plane.sqlite3",
  });

  assert.equal(result, resolve("/consumer/.northstar/runtime/control-plane.sqlite3"));
});

test("production factory configures SDK worker timeouts from runtime child timeout", async () => {
  const config = fixtureConfig({
    projectRoot: "/repo",
    repo: "owner/repo",
    hostAdapter: "codex",
  });
  config.runtime.childTimeoutSeconds = 1234;
  const created = await createProductionDependencies({
    config,
    usage: "watch",
    env: { GITHUB_TOKEN: "ghp_token" },
    runCommand: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
    fetch: async () => jsonResponse([]),
  });

  const driver = created.registry.resolve({
    workflow: loadWorkflow("tests/fixtures/workflows/issue-to-pr-release.yaml"),
    config,
    dependencies: {},
  }) as unknown as {
    worker: { factory: { input: { codexWorker: () => unknown; opencodeWorker: () => unknown } } };
  };
  const codex = driver.worker.factory.input.codexWorker() as { implementationTimeoutMs: number; verificationTimeoutMs: number };
  const opencode = driver.worker.factory.input.opencodeWorker() as { implementationTimeoutMs: number; verificationTimeoutMs: number };

  assert.equal(codex.implementationTimeoutMs, 1_234_000);
  assert.equal(codex.verificationTimeoutMs, 1_234_000);
  assert.equal(opencode.implementationTimeoutMs, 1_234_000);
  assert.equal(opencode.verificationTimeoutMs, 1_234_000);
});

test("production factory wires pi worker symmetrically with codex and opencode", async () => {
  const config = fixtureConfig({
    projectRoot: "/repo",
    repo: "owner/repo",
    hostAdapter: "pi",
  });
  const created = await createProductionDependencies({
    config,
    usage: "watch",
    env: { GITHUB_TOKEN: "ghp_token" },
    runCommand: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
    fetch: async () => jsonResponse([]),
    sdkWorkers: {
      codex: () => fakeWorker("codex"),
      opencode: () => fakeWorker("opencode"),
      pi: () => fakeWorker("pi"),
    },
  });

  const driver = created.registry.resolve({
    workflow: loadWorkflow("tests/fixtures/workflows/issue-to-pr-release.yaml"),
    config,
    dependencies: {},
  }) as unknown as {
    worker: { factory: { resolveHostForRole(roleName: string): string; workerForRole(roleName: string): { kind: string } } };
  };

  assert.equal(driver.worker.factory.resolveHostForRole("issue_worker"), "pi");
  assert.equal(driver.worker.factory.workerForRole("issue_worker").kind, "pi");
});

function fixtureConfig(input: {
  projectRoot: string;
  repo: string;
  hostAdapter: "codex" | "opencode" | "pi";
}): RuntimeConfig {
  const config = loadConfig("tests/fixtures/.northstar.yaml");
  return {
    ...config,
    project: { ...config.project, root: input.projectRoot },
    runtime: { ...config.runtime, hostAdapter: input.hostAdapter },
    github: { ...config.github, repo: input.repo },
  };
}

function fakeWorker(kind: "codex" | "opencode" | "pi"): SoftwareDevWorker & { kind: "codex" | "opencode" | "pi" } {
  return {
    kind,
    async runImplementation() {
      return { root_session_id: `${kind}-root`, child_run_id: `${kind}-child`, final_response: "ok", shell_fallbacks: 0 };
    },
    async runVerification() {
      return { root_session_id: `${kind}-root`, child_run_id: `${kind}-child`, final_response: "ok", shell_fallbacks: 0 };
    },
    async runRelease() {
      return { root_session_id: `${kind}-root`, child_run_id: `${kind}-child`, final_response: "ok", shell_fallbacks: 0 };
    },
  };
}

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}
