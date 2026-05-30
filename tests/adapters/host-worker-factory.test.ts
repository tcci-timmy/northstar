import assert from "node:assert/strict";
import { test } from "node:test";

import { HostWorkerFactory } from "../../src/adapters/host/worker-factory.ts";
import type { SoftwareDevWorker } from "../../src/orchestrator/software-dev-driver.ts";

test("role host resolver uses global default and role override", () => {
  const resolver = new HostWorkerFactory({
    defaultHost: "codex",
    roleOverrides: {
      pr_verifier: { host_adapter: "opencode" },
    },
    codexWorker: () => fakeWorker("codex"),
    opencodeWorker: () => fakeWorker("opencode"),
  });

  assert.equal(resolver.resolveHostForRole("issue_worker"), "codex");
  assert.equal(resolver.resolveHostForRole("pr_verifier"), "opencode");
  assert.equal(resolver.workerForRole("pr_verifier").kind, "opencode");
});

test("role host resolver rejects unknown host", () => {
  const resolver = new HostWorkerFactory({
    defaultHost: "codex",
    roleOverrides: {
      issue_worker: { host_adapter: "bad" },
    },
    codexWorker: () => fakeWorker("codex"),
    opencodeWorker: () => fakeWorker("opencode"),
  });

  assert.throws(() => resolver.workerForRole("issue_worker"), /HOST_ADAPTER_UNKNOWN/);
});

function fakeWorker(kind: "codex" | "opencode"): SoftwareDevWorker & { kind: "codex" | "opencode" } {
  return {
    kind,
    async runImplementation() {
      return { root_session_id: `${kind}-root`, child_run_id: `${kind}-child`, final_response: "ok", shell_fallbacks: 0 };
    },
    async runVerification() {
      return { root_session_id: `${kind}-root`, child_run_id: `${kind}-child`, final_response: "ok", shell_fallbacks: 0 };
    },
  };
}
