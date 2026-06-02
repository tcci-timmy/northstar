import assert from "node:assert/strict";
import { test } from "node:test";

import { CodexSdkSoftwareDevWorker } from "../../src/adapters/host/codex-worker.ts";
import { OpenCodeSdkSoftwareDevWorker } from "../../src/adapters/host/opencode-worker.ts";

test("codex sdk worker starts a thread and returns implementation output", async () => {
  let workingDirectory = "";
  let threadOptions: Record<string, unknown> = {};
  const worker = new CodexSdkSoftwareDevWorker({
    workingDirectory: "/repo",
    loader: async () => ({
      Codex: class {
        startThread(options: Record<string, unknown>) {
          workingDirectory = String(options.workingDirectory);
          threadOptions = options;
          return {
            id: "codex-root",
            async run(prompt: string) {
              return { finalResponse: `done:${prompt}` };
            },
          };
        }
      },
    }),
  });

  const result = await worker.runImplementation({
    issue_number: 1,
    issue_url: "https://github.test/issues/1",
    repo: "owner/repo",
    branch: "northstar/1",
    fixture_path: "fixture.json",
    fixture_content: "{}",
    prompt: "implement",
  });

  assert.equal(workingDirectory, "/repo");
  assert.equal(threadOptions.sandboxMode, "workspace-write");
  assert.equal(threadOptions.networkAccessEnabled, true);
  assert.equal(threadOptions.approvalPolicy, "never");
  assert.equal(result.root_session_id, "codex-root");
  assert.equal(result.child_run_id, "codex-root:implement");
  assert.equal(result.final_response, "done:implement");
  assert.equal(result.shell_fallbacks, 0);
});

test("codex sdk worker uses issue worktree as implementation working directory", async () => {
  let workingDirectory = "";
  const worker = new CodexSdkSoftwareDevWorker({
    workingDirectory: "/consumer-root",
    loader: async () => ({
      Codex: class {
        startThread(options: Record<string, unknown>) {
          workingDirectory = String(options.workingDirectory);
          return {
            id: "codex-root",
            async run() {
              return { finalResponse: "done" };
            },
          };
        }
      },
    }),
  });

  await worker.runImplementation({
    issue_number: 1,
    issue_url: "https://github.test/issues/1",
    repo: "owner/repo",
    branch: "northstar/1",
    worktree_path: "/consumer-root/.northstar/runtime/worktrees/issue-1",
    fixture_path: "fixture.json",
    fixture_content: "{}",
    prompt: "implement",
  });

  assert.equal(workingDirectory, "/consumer-root/.northstar/runtime/worktrees/issue-1");
});

test("codex sdk worker uses issue worktree as verification working directory", async () => {
  let workingDirectory = "";
  const worker = new CodexSdkSoftwareDevWorker({
    workingDirectory: "/consumer-root",
    loader: async () => ({
      Codex: class {
        startThread(options: Record<string, unknown>) {
          workingDirectory = String(options.workingDirectory);
          return {
            id: "codex-root",
            async run() {
              return { finalResponse: "verified" };
            },
          };
        }
      },
    }),
  });

  await worker.runVerification({
    pr_number: 1,
    pr_url: "https://github.test/pull/1",
    expected_fixture_path: "fixture.json",
    worktree_path: "/consumer-root/.northstar/runtime/worktrees/issue-1",
    prompt: "verify",
  });

  assert.equal(workingDirectory, "/consumer-root/.northstar/runtime/worktrees/issue-1");
});

test("codex sdk worker rejects invalid sdk exports", async () => {
  const worker = new CodexSdkSoftwareDevWorker({
    workingDirectory: "/repo",
    loader: async () => ({}),
  });

  await assert.rejects(() => worker.runVerification({
    pr_number: 1,
    pr_url: "https://github.test/pull/1",
    expected_fixture_path: "fixture.json",
    prompt: "verify",
  }), /HOST_SDK_CONFIG_INVALID/);
});

test("opencode sdk worker supports current SDK createOpencode shape", async () => {
  let closed = false;
  const worker = new OpenCodeSdkSoftwareDevWorker({
    workingDirectory: "/repo",
    loader: async () => ({
      createOpencode: async () => ({
        server: { close: () => { closed = true; } },
        client: {
          session: {
            create: async () => ({ data: { id: "opencode-root" } }),
            prompt: async () => ({
              data: {
                info: { id: "opencode-message" },
                parts: [{ text: "verification passed" }],
              },
            }),
          },
        },
      }),
    }),
  });

  const result = await worker.runVerification({
    pr_number: 7,
    pr_url: "https://github.test/pull/7",
    expected_fixture_path: "fixture.json",
    prompt: "verify",
  });
  await worker.dispose();

  assert.equal(result.root_session_id, "opencode-root");
  assert.equal(result.child_run_id, "opencode-message");
  assert.equal(result.session_id, "opencode-root");
  assert.equal(result.final_response, "verification passed");
  assert.equal(closed, true);
});

test("opencode sdk worker uses issue worktree as implementation working directory", async () => {
  let createDirectory = "";
  let promptDirectory = "";
  const worker = new OpenCodeSdkSoftwareDevWorker({
    workingDirectory: "/consumer-root",
    loader: async () => ({
      createOpencode: async () => ({
        client: {
          session: {
            create: async (options: { query?: { directory?: string } }) => {
              createDirectory = options.query?.directory ?? "";
              return { data: { id: "opencode-root" } };
            },
            prompt: async (options: { query?: { directory?: string } }) => {
              promptDirectory = options.query?.directory ?? "";
              return { data: { info: { id: "opencode-message" }, parts: [{ text: "done" }] } };
            },
          },
        },
      }),
    }),
  });

  await worker.runImplementation({
    issue_number: 1,
    issue_url: "https://github.test/issues/1",
    repo: "owner/repo",
    branch: "northstar/1",
    worktree_path: "/consumer-root/.northstar/runtime/worktrees/issue-1",
    fixture_path: "fixture.json",
    fixture_content: "{}",
    prompt: "implement",
  });

  assert.equal(createDirectory, "/consumer-root/.northstar/runtime/worktrees/issue-1");
  assert.equal(promptDirectory, "/consumer-root/.northstar/runtime/worktrees/issue-1");
});

test("opencode sdk worker uses issue worktree as verification working directory", async () => {
  let createDirectory = "";
  let promptDirectory = "";
  const worker = new OpenCodeSdkSoftwareDevWorker({
    workingDirectory: "/consumer-root",
    loader: async () => ({
      createOpencode: async () => ({
        client: {
          session: {
            create: async (options: { query?: { directory?: string } }) => {
              createDirectory = options.query?.directory ?? "";
              return { data: { id: "opencode-root" } };
            },
            prompt: async (options: { query?: { directory?: string } }) => {
              promptDirectory = options.query?.directory ?? "";
              return { data: { info: { id: "opencode-message" }, parts: [{ text: "verified" }] } };
            },
          },
        },
      }),
    }),
  });

  await worker.runVerification({
    pr_number: 1,
    pr_url: "https://github.test/pull/1",
    expected_fixture_path: "fixture.json",
    worktree_path: "/consumer-root/.northstar/runtime/worktrees/issue-1",
    prompt: "verify",
  });

  assert.equal(createDirectory, "/consumer-root/.northstar/runtime/worktrees/issue-1");
  assert.equal(promptDirectory, "/consumer-root/.northstar/runtime/worktrees/issue-1");
});

test("opencode sdk worker supports legacy SDK client shape and defaults missing optional fields", async () => {
  const worker = new OpenCodeSdkSoftwareDevWorker({
    workingDirectory: "/repo",
    loader: async () => ({
      createClient: () => ({
        startSession: async () => ({ id: "legacy-root" }),
        startChild: async () => ({ id: "legacy-child" }),
      }),
    }),
  });

  const result = await worker.runImplementation({
    issue_number: 1,
    issue_url: "https://github.test/issues/1",
    repo: "owner/repo",
    branch: "northstar/1",
    fixture_path: "fixture.json",
    fixture_content: "{}",
    prompt: "implement",
  });

  assert.equal(result.root_session_id, "legacy-root");
  assert.equal(result.child_run_id, "legacy-child");
  assert.equal(result.session_id, "legacy-child");
  assert.equal(result.final_response, "");
});

test("opencode sdk worker rejects missing session APIs", async () => {
  const worker = new OpenCodeSdkSoftwareDevWorker({
    workingDirectory: "/repo",
    loader: async () => ({ createClient: () => ({}) }),
  });

  await assert.rejects(() => worker.runImplementation({
    issue_number: 1,
    issue_url: "https://github.test/issues/1",
    repo: "owner/repo",
    branch: "northstar/1",
    fixture_path: "fixture.json",
    fixture_content: "{}",
    prompt: "implement",
  }), /HOST_SDK_CONFIG_INVALID/);
});
