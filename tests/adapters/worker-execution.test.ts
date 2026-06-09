import test from "node:test";
import assert from "node:assert/strict";

import { resolveWorkerRunContext, withExecutionTimeout } from "../../src/adapters/host/worker-execution.ts";

test("resolveWorkerRunContext resolves implementation worktree paths", async () => {
  const context = await resolveWorkerRunContext({
    input: {
      timeout_ms: 42_000,
      worktree_path: "agent-owned://codex/northstar/issue-7",
    },
    fallbackTimeoutMs: 300_000,
    defaultWorkingDirectory: "/repo",
    useWorktreePath: true,
  });

  assert.equal(context.timeoutMs, 42_000);
  assert.equal(context.workingDirectory, "/repo/.northstar/runtime/stage-roots/issue-7");
});

test("resolveWorkerRunContext keeps default working directory for release runs", async () => {
  const context = await resolveWorkerRunContext({
    input: {
      worktree_path: "agent-owned://codex/northstar/issue-7",
    },
    fallbackTimeoutMs: 180_000,
    defaultWorkingDirectory: "/repo",
    useWorktreePath: false,
  });

  assert.equal(context.timeoutMs, 180_000);
  assert.equal(context.workingDirectory, "/repo");
});

test("withExecutionTimeout resolves successful operations", async () => {
  const result = await withExecutionTimeout({
    operation: Promise.resolve("ok"),
    timeoutMs: 1_000,
    timeoutMessage: "timed out",
  });

  assert.equal(result, "ok");
});

test("withExecutionTimeout throws timeout error and runs cleanup hook", async () => {
  let cleanupCount = 0;
  await assert.rejects(
    () => withExecutionTimeout({
      operation: new Promise((resolve) => setTimeout(() => resolve("late"), 30)),
      timeoutMs: 5,
      timeoutMessage: "worker timed out",
      onTimeout: () => {
        cleanupCount += 1;
      },
    }),
    /worker timed out/,
  );
  assert.equal(cleanupCount, 1);
});
