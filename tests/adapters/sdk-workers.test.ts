import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { CodexSdkSoftwareDevWorker } from "../../src/adapters/host/codex-worker.ts";
import {
  buildCapabilityReport,
  parseHostModelReference,
  productionHostNames,
} from "../../src/adapters/host/capabilities.ts";
import { OpenCodeSdkSoftwareDevWorker } from "../../src/adapters/host/opencode-worker.ts";
import { PiSdkSoftwareDevWorker } from "../../src/adapters/host/pi-worker.ts";
import { PiManagedAgentAdapter } from "../../src/adapters/host/pi-managed-agent.ts";
import * as piWorkerModule from "../../src/adapters/host/pi-worker.ts";
import { piLoader, piSdkPackageName } from "../../src/adapters/host/sdk-loaders.ts";

test("host capability helpers normalize model references and reports", () => {
  assert.deepEqual(productionHostNames, ["codex", "opencode", "pi"]);
  assert.deepEqual(parseHostModelReference(undefined), undefined);
  assert.deepEqual(parseHostModelReference("gpt-5"), { modelId: "gpt-5" });
  assert.deepEqual(parseHostModelReference("openai/gpt-5"), { provider: "openai", modelId: "gpt-5" });
  assert.deepEqual(buildCapabilityReport({
    host: "pi",
    applied: ["model"],
    defaulted: ["agent"],
    unsupported: ["load_skills", "mcp_servers"],
  }), {
    host: "pi",
    applied: ["model"],
    defaulted: ["agent"],
    unsupported: ["load_skills", "mcp_servers"],
  });
});

test("pi SDK loader pins concrete package name behind dynamic import boundary", () => {
  assert.equal(piSdkPackageName(), "@earendil-works/pi-coding-agent");
  assert.match(piLoader.toString(), /import\("@earendil-works\/pi-coding-agent"\)/);
});

test("pi session adaptation forwards live state and session methods", async () => {
  const adaptPiSession = (piWorkerModule as Record<string, unknown>).adaptPiSession as undefined | ((raw: unknown) => {
    sessionId: string;
    sessionFile?: string;
    isStreaming: boolean;
    subscribe(next: (event: unknown) => void): () => void;
    prompt(prompt: string): Promise<void>;
    steer(prompt: string): Promise<void>;
    followUp(prompt: string): Promise<void>;
    abort(): Promise<void>;
    dispose(): void;
  });
  assert.equal(typeof adaptPiSession, "function");

  const calls: string[] = [];
  const backingSession = {
    sessionId: "pi-session-1",
    sessionFile: "/sessions/one.jsonl",
    isStreaming: false,
    subscribe(next: (event: unknown) => void) {
      calls.push("subscribe");
      next({ type: "ready" });
      return () => calls.push("unsubscribe");
    },
    async prompt(prompt: string) { calls.push(`prompt:${prompt}`); },
    async steer(prompt: string) { calls.push(`steer:${prompt}`); },
    async followUp(prompt: string) { calls.push(`followUp:${prompt}`); },
    async abort() { calls.push("abort"); },
    dispose() { calls.push("dispose"); },
  };
  const session = adaptPiSession!({ session: backingSession });

  backingSession.sessionId = "pi-session-2";
  backingSession.sessionFile = "/sessions/two.jsonl";
  backingSession.isStreaming = true;
  assert.equal(session.sessionId, "pi-session-2");
  assert.equal(session.sessionFile, "/sessions/two.jsonl");
  assert.equal(session.isStreaming, true);

  let event: unknown;
  const unsubscribe = session.subscribe((value) => { event = value; });
  await session.prompt("implement");
  await session.steer("adjust");
  await session.followUp("continue");
  await session.abort();
  session.dispose();
  unsubscribe();
  assert.deepEqual(event, { type: "ready" });
  assert.deepEqual(calls, [
    "subscribe",
    "prompt:implement",
    "steer:adjust",
    "followUp:continue",
    "abort",
    "dispose",
    "unsubscribe",
  ]);
});

test("requirePiSdk rejects missing SessionManager.open and forwards its full signature", () => {
  const requirePiSdk = (piWorkerModule as Record<string, unknown>).requirePiSdk as undefined | ((raw: unknown) => {
    SessionManager: {
      open(path: string, sessionDir?: string, cwdOverride?: string): unknown;
    };
  });
  assert.equal(typeof requirePiSdk, "function");

  const manager = { getSessionId: () => "session", getSessionFile: () => "/session.jsonl" };
  const baseSdk = {
    SessionManager: {
      create: () => manager,
      forkFrom: () => manager,
    },
    createAgentSession: async () => ({}),
  };
  assert.throws(
    () => requirePiSdk!(baseSdk),
    /SessionManager\.create, SessionManager\.open, SessionManager\.forkFrom, or createAgentSession/,
  );

  const openArguments: unknown[][] = [];
  const sdk = requirePiSdk!({
    ...baseSdk,
    SessionManager: {
      ...baseSdk.SessionManager,
      open(...args: unknown[]) {
        openArguments.push(args);
        return manager;
      },
    },
  });
  assert.equal(sdk.SessionManager.open("/session.jsonl", "/sessions", "/repo"), manager);
  assert.deepEqual(openArguments, [["/session.jsonl", "/sessions", "/repo"]]);
});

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

test("codex sdk worker loads available role skills into the prompt", async () => {
  let capturedPrompt = "";
  const worker = new CodexSdkSoftwareDevWorker({
    workingDirectory: "/repo",
    loader: async () => ({
      Codex: class {
        startThread() {
          return {
            id: "codex-root",
            async run(prompt: string) {
              capturedPrompt = prompt;
              return { finalResponse: "done" };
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
    role_name: "implementation_agent",
    role: {
      run_mode: "background_child",
      agent: "build",
      load_skills: ["northstar-implementation-artifact-guard"],
      timeout_seconds: 5,
    },
  });

  assert.match(capturedPrompt, /Host-loaded role skills \(must follow before final response\)/);
  assert.match(capturedPrompt, /Northstar Implementation Artifact Guard/);
  assert.match(capturedPrompt, /Task prompt:\n\nimplement/);
  assert.deepEqual(result.capability_report, {
    host: "codex",
    applied: ["load_skills"],
    defaulted: [],
    unsupported: ["agent"],
  });
});

test("codex sdk worker reports stream session before sending the prompt", async () => {
  const calls: string[] = [];
  const worker = new CodexSdkSoftwareDevWorker({
    workingDirectory: "/repo",
    loader: async () => ({
      Codex: class {
        startThread() {
          calls.push("startThread");
          return {
            id: "codex-stream-root",
            async runStreamed() {
              calls.push("runStreamed");
              return {
                events: (async function* () {
                  yield { type: "thread.started", thread_id: "codex-stream-root" };
                  yield { type: "item.completed", item: { type: "agent_message", id: "msg", text: "done" } };
                  yield { type: "turn.completed", usage: null };
                })(),
              };
            },
            async run() {
              calls.push("run");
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
    fixture_path: "fixture.json",
    fixture_content: "{}",
    prompt: "implement",
    on_stream_session_started: async (session) => {
      calls.push(`stream:${session.stream_session_id}:${session.stream_adapter}`);
    },
  });

  assert.deepEqual(calls, [
    "startThread",
    "runStreamed",
    "stream:codex-stream-root:codex",
  ]);
});

test("codex sdk worker waits for streamed thread id before reporting stream session", async () => {
  const calls: string[] = [];
  let rootId: string | null = null;
  const worker = new CodexSdkSoftwareDevWorker({
    workingDirectory: "/repo",
    loader: async () => ({
      Codex: class {
        startThread() {
          calls.push("startThread");
          return {
            get id() {
              return rootId;
            },
            async runStreamed() {
              calls.push(`runStreamed:${rootId}`);
              return {
                events: (async function* () {
                  rootId = "codex-delayed-root";
                  yield { type: "thread.started", thread_id: "codex-delayed-root" };
                  yield { type: "item.completed", item: { type: "agent_message", id: "msg", text: "done delayed" } };
                  yield { type: "turn.completed", usage: null };
                })(),
              };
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
    on_stream_session_started: async (session) => {
      calls.push(`stream:${session.stream_session_id}:${session.stream_child_run_id}`);
    },
  });

  assert.deepEqual(calls, [
    "startThread",
    "runStreamed:null",
    "stream:codex-delayed-root:codex-delayed-root:implement",
  ]);
  assert.equal(result.root_session_id, "codex-delayed-root");
  assert.equal(result.child_run_id, "codex-delayed-root:implement");
  assert.equal(result.session_id, "codex-delayed-root");
  assert.equal(result.final_response, "done delayed");
});

test("codex sdk worker isolates agent-owned implementation sessions in issue stage roots", async () => {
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
    worktree_path: "agent-owned://codex/northstar-production/issue-1",
    fixture_path: "fixture.json",
    fixture_content: "{}",
    prompt: "implement",
  });

  assert.equal(workingDirectory, "/consumer-root/.northstar/runtime/stage-roots/issue-1");
});

test("codex sdk worker isolates agent-owned verification sessions in issue stage roots", async () => {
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
    worktree_path: "agent-owned://codex/northstar-production/issue-1",
    prompt: "verify",
  });

  assert.equal(workingDirectory, "/consumer-root/.northstar/runtime/stage-roots/issue-1");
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

test("opencode sdk worker isolates agent-owned implementation sessions in issue stage roots", async () => {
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
    worktree_path: "agent-owned://opencode/northstar-production/issue-1",
    fixture_path: "fixture.json",
    fixture_content: "{}",
    prompt: "implement",
  });

  assert.equal(createDirectory, "/consumer-root/.northstar/runtime/stage-roots/issue-1");
  assert.equal(promptDirectory, "/consumer-root/.northstar/runtime/stage-roots/issue-1");
});

test("opencode sdk worker supports legacy SDK client shape and applies role agent", async () => {
  let startSessionOptions: Record<string, unknown> = {};
  const worker = new OpenCodeSdkSoftwareDevWorker({
    workingDirectory: "/repo",
    loader: async () => ({
      createClient: () => ({
        startSession: async (options: Record<string, unknown>) => {
          startSessionOptions = options;
          return { id: "legacy-root" };
        },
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
    role_name: "issue_worker",
    role: {
      run_mode: "background_child",
      agent: "review",
      model: "openai/gpt-5",
      load_skills: ["browser-qa"],
      timeout_seconds: 5,
    },
    timeout_ms: 5_000,
  });

  assert.equal(startSessionOptions.agent, "review");
  assert.equal(result.root_session_id, "legacy-root");
  assert.equal(result.child_run_id, "legacy-child");
  assert.equal(result.session_id, "legacy-child");
  assert.equal(result.final_response, "");
  assert.deepEqual(result.capability_report, {
    host: "opencode",
    applied: ["agent"],
    defaulted: [],
    unsupported: ["model", "load_skills"],
  });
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

test("codex sdk worker reports unsupported optional role capabilities and uses role timeout", async () => {
  let timeoutStarted = false;
  const worker = new CodexSdkSoftwareDevWorker({
    workingDirectory: "/repo",
    implementationTimeoutMs: 100,
    loader: async () => ({
      Codex: class {
        startThread() {
          return {
            id: "codex-root",
            async run() {
              timeoutStarted = true;
              await new Promise((resolve) => setTimeout(resolve, 20));
              return { finalResponse: "late" };
            },
          };
        }
      },
    }),
  });

  await assert.rejects(() => worker.runImplementation({
    issue_number: 1,
    issue_url: "https://github.test/issues/1",
    repo: "owner/repo",
    branch: "northstar/1",
    fixture_path: "fixture.json",
    fixture_content: "{}",
    prompt: "implement",
    role_name: "issue_worker",
    role: {
      run_mode: "background_child",
      agent: "build",
      model: "openai/gpt-5",
      load_skills: ["tdd"],
      timeout_seconds: 1,
    },
    timeout_ms: 1,
  }), /CODEX_CREDENTIAL_MISSING/);
  assert.equal(timeoutStarted, true);
});

test("codex sdk worker reports capability status for role metadata", async () => {
  const worker = new CodexSdkSoftwareDevWorker({
    workingDirectory: "/repo",
    loader: async () => ({
      Codex: class {
        startThread() {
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

  const result = await worker.runImplementation({
    issue_number: 1,
    issue_url: "https://github.test/issues/1",
    repo: "owner/repo",
    branch: "northstar/1",
    fixture_path: "fixture.json",
    fixture_content: "{}",
    prompt: "implement",
    role_name: "issue_worker",
    role: {
      run_mode: "background_child",
      agent: "build",
      model: "openai/gpt-5",
      load_skills: ["tdd"],
      timeout_seconds: 5,
    },
    timeout_ms: 5_000,
  });

  assert.deepEqual(result.capability_report, {
    host: "codex",
    applied: [],
    defaulted: [],
    unsupported: ["agent", "model", "load_skills"],
  });
});

test("opencode sdk worker passes role agent and reports unsupported skills", async () => {
  let createBody: Record<string, unknown> = {};
  const worker = new OpenCodeSdkSoftwareDevWorker({
    workingDirectory: "/repo",
    loader: async () => ({
      createOpencode: async () => ({
        client: {
          session: {
            create: async (options: { body?: Record<string, unknown> }) => {
              createBody = options.body ?? {};
              return { data: { id: "opencode-root" } };
            },
            prompt: async () => ({
              data: {
                info: { id: "opencode-message" },
                parts: [{ text: "done" }],
              },
            }),
          },
        },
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
    role_name: "issue_worker",
    role: {
      run_mode: "background_child",
      agent: "review",
      model: "openai/gpt-5",
      load_skills: ["browser-qa"],
      timeout_seconds: 5,
    },
    timeout_ms: 5_000,
  });

  assert.equal(createBody.agent, "review");
  assert.deepEqual(result.capability_report, {
    host: "opencode",
    applied: ["agent"],
    defaulted: [],
    unsupported: ["model", "load_skills"],
  });
});

test("opencode sdk worker loads available role skills into root and child prompts", async () => {
  let rootPrompt = "";
  let childPrompt = "";
  const worker = new OpenCodeSdkSoftwareDevWorker({
    workingDirectory: "/repo",
    loader: async () => ({
      createClient: () => ({
        async startSession(options: Record<string, unknown>) {
          rootPrompt = String(options.prompt ?? "");
          return { id: "legacy-root" };
        },
        async startChild(options: Record<string, unknown>) {
          childPrompt = String(options.prompt ?? "");
          return { id: "legacy-child", sessionId: "legacy-child", finalResponse: "done" };
        },
      }),
    }),
  });

  const result = await worker.runVerification({
    pr_number: 1,
    pr_url: "https://github.test/pull/1",
    expected_fixture_path: "fixture.json",
    prompt: "verify",
    role_name: "verifier_agent",
    role: {
      run_mode: "background_child",
      agent: "review",
      load_skills: ["northstar-verification-artifact-guard"],
      timeout_seconds: 5,
    },
  });

  assert.match(rootPrompt, /Northstar Verification Artifact Guard/);
  assert.match(childPrompt, /Northstar Verification Artifact Guard/);
  assert.match(childPrompt, /Task prompt:\n\nverify/);
  assert.deepEqual(result.capability_report, {
    host: "opencode",
    applied: ["agent", "load_skills"],
    defaulted: [],
    unsupported: [],
  });
});

test("pi sdk worker starts session, prompts, extracts final assistant text, and reports capabilities", async () => {
  const sessionManagers: Array<{ cwd: string }> = [];
  const forkedSessions: Array<{ sourcePath: string; targetCwd: string; parentSession?: string }> = [];
  const createOptions: Record<string, unknown>[] = [];
  const prompts: Array<{ sessionId: string; prompt: string }> = [];
  const rootSessionFile = createPiSessionFile("pi-root-session");
  const worker = new PiSdkSoftwareDevWorker({
    workingDirectory: "/repo",
    loader: async () => fakePiSdk({
      sessionManagers,
      forkedSessions,
      createOptions,
      prompts,
      finalText: "pi completed",
      event: {
        type: "agent_end",
        willRetry: false,
        usage: {
          input: 1_000,
          output: 500,
          cacheRead: 250,
          cacheWrite: 50,
          cost: { total: 0.42 },
        },
        messages: [{
          role: "assistant",
          content: [{ type: "text", text: "pi completed" }],
        }],
      },
      model: { id: "gpt-5", provider: "openai" },
      rootSessionFile,
    }),
  });

  const result = await worker.runImplementation({
    issue_number: 1,
    issue_url: "https://github.test/issues/1",
    repo: "owner/repo",
    branch: "northstar/1",
    worktree_path: "/repo/.northstar/runtime/worktrees/issue-1",
    fixture_path: "fixture.json",
    fixture_content: "{}",
    prompt: "implement",
    role_name: "issue_worker",
    role: {
      run_mode: "background_child",
      agent: "build",
      model: "openai/gpt-5",
      load_skills: ["tdd"],
      timeout_seconds: 5,
    },
    timeout_ms: 5_000,
  });

  assert.deepEqual(sessionManagers, [{ cwd: "/repo/.northstar/runtime/worktrees/issue-1" }]);
  assert.deepEqual(forkedSessions, [{
    sourcePath: rootSessionFile,
    targetCwd: "/repo/.northstar/runtime/worktrees/issue-1",
    parentSession: rootSessionFile,
  }]);
  assert.equal(createOptions.length, 2);
  assert.equal(createOptions[0].cwd, "/repo/.northstar/runtime/worktrees/issue-1");
  assert.equal("thinkingLevel" in createOptions[0], false);
  assert.equal((createOptions[0].sessionManager as { id?: string }).id, "pi-root-session");
  assert.equal(createOptions[1].cwd, "/repo/.northstar/runtime/worktrees/issue-1");
  assert.equal("thinkingLevel" in createOptions[1], false);
  assert.equal((createOptions[1].sessionManager as { id?: string }).id, "pi-child-session");
  assert.equal((createOptions[1].sessionManager as { parentSession?: string }).parentSession, rootSessionFile);
  assert.equal(typeof createOptions[1].authStorage, "object");
  assert.equal(typeof createOptions[1].modelRegistry, "object");
  assert.equal(
    (createOptions[1].modelRegistry as { authStorage?: unknown }).authStorage,
    createOptions[1].authStorage,
  );
  assert.equal((createOptions[1].model as { id: string }).id, "gpt-5");
  assert.equal(result.root_session_id, "pi-root-session");
  assert.equal(result.child_run_id, "pi-child-session");
  assert.equal(result.session_id, "pi-child-session");
  assert.equal(result.final_response, "pi completed");
  assert.equal(typeof result.telemetry?.durationMs, "number");
  assert.equal(result.telemetry?.errorCount, 0);
  assert.equal(result.telemetry?.tokenUsage?.total, 1_800);
  assert.equal(result.telemetry?.cost?.estimatedUsd, 0.42);
  assert.deepEqual(prompts, [{ sessionId: "pi-child-session", prompt: "implement" }]);
  assert.deepEqual(result.capability_report, {
    host: "pi",
    applied: ["model"],
    defaulted: ["agent"],
    unsupported: ["load_skills"],
  });
});

test("pi managed adapter rehydrates idempotent roots and children from its durable registry", async () => {
  const workingDirectory = mkdtempSync(join(tmpdir(), "northstar-pi-managed-registry-"));
  const sessionManagers: Array<{ cwd: string }> = [];
  const forkedSessions: Array<{ sourcePath: string; targetCwd: string; parentSession?: string }> = [];
  const createOptions: Record<string, unknown>[] = [];
  const compactions: Array<{ branchFromId: string | null; summary: string; details: unknown }> = [];
  const sdk = fakePiSdk({
    sessionManagers,
    forkedSessions,
    createOptions,
    compactions,
    finalText: "",
    model: { id: "gpt-5", provider: "openai" },
  }) as ReturnType<typeof fakePiSdk> & {
    SettingsManager: { inMemory(): Record<string, unknown> };
    DefaultResourceLoader: new() => { reload(): Promise<void> };
  };
  sdk.SettingsManager = { inMemory: () => ({}) };
  sdk.DefaultResourceLoader = class {
    async reload() {}
  };
  const input = {
    issueId: "github:123",
    issueNumber: 123,
    stage: "implementation",
    stageSessionId: "stage:github:123:implementation:1",
    roleName: "implementation_root",
    model: "openai/gpt-5",
    tools: [],
    loadSkills: [],
    workingDirectory,
    prompt: "bounded root prompt",
    idempotencyKey: "managed-root:github:123:implementation:1",
  };

  const firstAdapter = new PiManagedAgentAdapter({ workingDirectory, loader: async () => sdk });
  const reserved = await firstAdapter.prepareRoot(input);
  const pendingReplay = await firstAdapter.prepareRoot(input);
  assert.deepEqual(pendingReplay, reserved);
  await assert.rejects(
    firstAdapter.prepareRoot({ ...input, prompt: "conflicting root prompt" }),
    /PI_MANAGED_IDEMPOTENCY_CONFLICT: create_root/,
  );
  const first = await firstAdapter.activateRoot({ root: reserved, idempotencyKey: input.idempotencyKey });
  const forkInput = {
    root: first,
    tasks: [{
      task_id: "diagnose",
      stage_session_id: input.stageSessionId,
      stage: input.stage,
      title: "Diagnose",
      objective: "Inspect the implementation",
      profile: "scout",
      profile_digest: "a".repeat(64),
      required: true,
      depends_on: [],
      read_scope: ["src"],
      write_scope: [],
      workspace_mode: "read_only" as const,
      expected_result: "task_result" as const,
      max_attempts: 2,
      max_correction_rounds: 1,
      timeout_seconds: 300,
      status: "ready" as const,
    }],
    profiles: { scout: { model: "openai/gpt-5", tools: ["read"], workspace_mode: "read_only" } },
    maxParallel: 1,
    idempotencyKey: "managed-fork:stage:github:123:implementation:1:diagnose",
  };
  const children = await firstAdapter.forkChildren(forkInput);
  const restarted = new PiManagedAgentAdapter({ workingDirectory, loader: async () => sdk });
  const replay = await restarted.createRoot(input);
  const replayedChildren = await restarted.forkChildren({ ...forkInput, root: replay });
  const inspected = await restarted.inspectTree({
    root: replay,
    issueId: input.issueId,
    stageSessionId: input.stageSessionId,
    idempotencyKey: "managed-inspect:stage:github:123:implementation:1",
  });

  assert.deepEqual(replay, first);
  assert.deepEqual(replayedChildren, children);
  assert.equal(inspected.children[0]?.sessionId, children[0]?.sessionId);
  assert.equal(sessionManagers.length, 1);
  assert.equal(forkedSessions.length, 1);
  assert.equal(createOptions.length, 2);

  const compacted = await restarted.compactSession!({
    session: replayedChildren[0],
    summary: "bounded correction handoff",
    idempotencyKey: "managed-child-compact:run:diagnose:1:2",
  });
  assert.equal(compacted.sessionId, replayedChildren[0]?.sessionId);
  assert.deepEqual(compactions, [{
    branchFromId: "pi-leaf",
    summary: "bounded correction handoff",
    details: {
      northstar: "managed_session_compaction",
      idempotency_key: "managed-child-compact:run:diagnose:1:2",
    },
  }]);
});

test("pi managed adapter rebuilds an idempotent root whose durable session file disappeared", async () => {
  const workingDirectory = mkdtempSync(join(tmpdir(), "northstar-pi-managed-missing-root-"));
  const sessionManagers: Array<{ cwd: string }> = [];
  const createOptions: Record<string, unknown>[] = [];
  const sdk = fakePiSdk({
    sessionManagers,
    createOptions,
    finalText: "",
    model: { id: "gpt-5", provider: "openai" },
  }) as ReturnType<typeof fakePiSdk> & {
    SettingsManager: { inMemory(): Record<string, unknown> };
    DefaultResourceLoader: new() => { reload(): Promise<void> };
  };
  sdk.SettingsManager = { inMemory: () => ({}) };
  sdk.DefaultResourceLoader = class {
    async reload() {}
  };
  const input = {
    issueId: "github:missing-root",
    issueNumber: 321,
    stage: "implementation",
    stageSessionId: "stage:github:missing-root:implementation:1",
    roleName: "implementation_root",
    model: "openai/gpt-5",
    tools: [],
    loadSkills: [],
    workingDirectory,
    prompt: "bounded root prompt",
    idempotencyKey: "managed-root:github:missing-root:implementation:1",
  };

  const firstAdapter = new PiManagedAgentAdapter({ workingDirectory, loader: async () => sdk });
  const first = await firstAdapter.createRoot(input);
  rmSync(first.sessionFile);

  const restarted = new PiManagedAgentAdapter({ workingDirectory, loader: async () => sdk });
  const rebuilt = await restarted.createRoot(input);

  assert.equal(rebuilt.sessionStatus, "resumable");
  assert.equal(sessionManagers.length, 2);
  assert.equal(createOptions.length, 2);
});

test("pi sdk worker loads available role skills into prompted task", async () => {
  const prompts: Array<{ sessionId: string; prompt: string }> = [];
  const worker = new PiSdkSoftwareDevWorker({
    workingDirectory: "/repo",
    loader: async () => fakePiSdk({
      sessionManagers: [],
      forkedSessions: [],
      createOptions: [],
      prompts,
      finalText: "release done",
    }),
  });

  const result = await worker.runRelease({
    prompt: "release",
    role_name: "release_agent",
    role: {
      run_mode: "background_child",
      agent: "release",
      load_skills: ["northstar-release-artifact-guard"],
      timeout_seconds: 5,
    },
    timeout_ms: 5_000,
  });

  assert.equal(prompts.length, 1);
  assert.match(prompts[0].prompt, /Northstar Release Artifact Guard/);
  assert.match(prompts[0].prompt, /Task prompt:\n\nrelease/);
  assert.deepEqual(result.capability_report, {
    host: "pi",
    applied: ["load_skills"],
    defaulted: ["model", "agent"],
    unsupported: [],
  });
});

test("pi sdk worker waits for root session file header before forking child session", async () => {
  const rootSessionFile = createPiSessionFile("pi-root-session", "");
  const forkedSessions: Array<{ sourcePath: string; targetCwd: string; parentSession?: string }> = [];
  const worker = new PiSdkSoftwareDevWorker({
    workingDirectory: "/repo",
    loader: async () => fakePiSdk({
      sessionManagers: [],
      forkedSessions,
      createOptions: [],
      finalText: "pi completed after delayed root header",
      rootSessionFile,
      onRootSessionCreated() {
        setTimeout(() => {
          writeFileSync(rootSessionFile, piSessionHeader("pi-root-session"));
        }, 75);
      },
    }),
  });

  const result = await worker.runImplementation({
    issue_number: 1,
    issue_url: "https://github.test/issues/1",
    repo: "owner/repo",
    branch: "northstar/1",
    prompt: "implement",
    timeout_ms: 5_000,
  });

  assert.equal(result.session_id, "pi-child-session");
  assert.deepEqual(forkedSessions, [{
    sourcePath: rootSessionFile,
    targetCwd: "/repo",
    parentSession: rootSessionFile,
  }]);
});

test("pi sdk worker creates missing root session header before forking child session", async () => {
  const rootSessionFile = missingPiSessionFile("pi-root-session");
  const forkedSessions: Array<{ sourcePath: string; targetCwd: string; parentSession?: string }> = [];
  const worker = new PiSdkSoftwareDevWorker({
    workingDirectory: "/repo",
    loader: async () => fakePiSdk({
      sessionManagers: [],
      forkedSessions,
      createOptions: [],
      finalText: "pi completed with synthesized root header",
      rootSessionFile,
    }),
  });

  const result = await worker.runImplementation({
    issue_number: 1,
    issue_url: "https://github.test/issues/1",
    repo: "owner/repo",
    branch: "northstar/1",
    prompt: "implement",
    timeout_ms: 5_000,
  });

  assert.equal(result.session_id, "pi-child-session");
  assert.deepEqual(forkedSessions, [{
    sourcePath: rootSessionFile,
    targetCwd: "/repo",
    parentSession: rootSessionFile,
  }]);
});

test("pi sdk worker defaults unqualified model without passing model option", async () => {
  const createOptions: Record<string, unknown>[] = [];
  const worker = new PiSdkSoftwareDevWorker({
    workingDirectory: "/repo",
    loader: async () => fakePiSdk({
      sessionManagers: [],
      createOptions,
      finalText: "verified",
    }),
  });

  const result = await worker.runVerification({
    pr_number: 1,
    pr_url: "https://github.test/pull/1",
    expected_fixture_path: "fixture.json",
    prompt: "verify",
    role_name: "pr_verifier",
    role: {
      run_mode: "background_child",
      agent: "review",
      model: "gpt-5",
      load_skills: [],
      timeout_seconds: 5,
    },
    timeout_ms: 5_000,
  });

  assert.equal("model" in createOptions[0], false);
  assert.equal("model" in createOptions[1], false);
  assert.equal(result.final_response, "verified");
  assert.deepEqual(result.capability_report, {
    host: "pi",
    applied: [],
    defaulted: ["model", "agent"],
    unsupported: [],
  });
});

test("pi sdk worker uses issue worktree as verification working directory", async () => {
  const sessionManagers: Array<{ cwd: string }> = [];
  const createOptions: Record<string, unknown>[] = [];
  const worker = new PiSdkSoftwareDevWorker({
    workingDirectory: "/repo",
    loader: async () => fakePiSdk({
      sessionManagers,
      forkedSessions: [],
      createOptions,
      finalText: "verified",
    }),
  });

  await worker.runVerification({
    pr_number: 1,
    pr_url: "https://github.test/pull/1",
    expected_fixture_path: "fixture.json",
    worktree_path: "/repo/.northstar/runtime/worktrees/issue-1",
    prompt: "verify",
    role_name: "pr_verifier",
    role: {
      run_mode: "background_child",
      agent: "review",
      model: "gpt-5",
      load_skills: [],
      timeout_seconds: 5,
    },
    timeout_ms: 5_000,
  });

  assert.deepEqual(sessionManagers, [{ cwd: "/repo/.northstar/runtime/worktrees/issue-1" }]);
  assert.equal(createOptions[0].cwd, "/repo/.northstar/runtime/worktrees/issue-1");
  assert.equal(createOptions[1].cwd, "/repo/.northstar/runtime/worktrees/issue-1");
  assert.equal((createOptions[1].sessionManager as { id?: string }).id, "pi-child-session");
});

test("pi sdk worker isolates agent-owned verification sessions in issue stage roots", async () => {
  const sessionManagers: Array<{ cwd: string }> = [];
  const createOptions: Record<string, unknown>[] = [];
  const worker = new PiSdkSoftwareDevWorker({
    workingDirectory: "/repo",
    loader: async () => fakePiSdk({
      sessionManagers,
      forkedSessions: [],
      createOptions,
      finalText: "verified",
    }),
  });

  await worker.runVerification({
    pr_number: 1,
    pr_url: "https://github.test/pull/1",
    expected_fixture_path: "fixture.json",
    worktree_path: "agent-owned://pi/northstar-production/issue-1",
    prompt: "verify",
    role_name: "pr_verifier",
    role: {
      run_mode: "background_child",
      agent: "review",
      model: "gpt-5",
      load_skills: [],
      timeout_seconds: 5,
    },
    timeout_ms: 5_000,
  });

  assert.deepEqual(sessionManagers, [{ cwd: "/repo/.northstar/runtime/stage-roots/issue-1" }]);
  assert.equal(createOptions[0].cwd, "/repo/.northstar/runtime/stage-roots/issue-1");
  assert.equal(createOptions[1].cwd, "/repo/.northstar/runtime/stage-roots/issue-1");
  assert.equal((createOptions[1].sessionManager as { id?: string }).id, "pi-child-session");
});

test("pi sdk worker rejects missing final assistant text", async () => {
  const worker = new PiSdkSoftwareDevWorker({
    workingDirectory: "/repo",
    loader: async () => fakePiSdk({
      sessionManagers: [],
      createOptions: [],
      finalText: "",
    }),
  });

  await assert.rejects(() => worker.runVerification({
    pr_number: 1,
    pr_url: "https://github.test/pull/1",
    expected_fixture_path: "fixture.json",
    prompt: "verify",
    role_name: "pr_verifier",
    role: {
      run_mode: "background_child",
      agent: "review",
      model: "gpt-5",
      load_skills: [],
      timeout_seconds: 5,
    },
    timeout_ms: 5_000,
  }), /PI_EMPTY_FINAL_RESPONSE/);
});

test("pi sdk worker reports provider errors from final agent_end events", async () => {
  const worker = new PiSdkSoftwareDevWorker({
    workingDirectory: "/repo",
    loader: async () => ({
      SessionManager: fakePiSessionManagers(),
      async createAgentSession(options: Record<string, unknown>) {
        const sessionId = (options.sessionManager as { getSessionId?: () => string })?.getSessionId?.() ?? "pi-session-error";
        return {
          session: {
            sessionId,
            subscribe(next: (event: unknown) => void) {
              this.listener = next;
              return () => {
                this.listener = undefined;
              };
            },
            async prompt() {
              this.listener?.({
                type: "agent_end",
                willRetry: false,
                messages: [{
                  role: "assistant",
                  content: [],
                  stopReason: "error",
                  errorMessage: "OpenAI API error (400): invalid_request_body",
                }],
              });
            },
            dispose() {},
            listener: undefined as ((event: unknown) => void) | undefined,
          },
        };
      },
    }),
  });

  await assert.rejects(() => worker.runVerification({
    pr_number: 1,
    pr_url: "https://github.test/pull/1",
    expected_fixture_path: "fixture.json",
    prompt: "verify",
    timeout_ms: 1_000,
  }), /PI_AGENT_ERROR: OpenAI API error \(400\): invalid_request_body/);
});

test("pi sdk worker reports provider errors from message events", async () => {
  const worker = new PiSdkSoftwareDevWorker({
    workingDirectory: "/repo",
    loader: async () => fakePiSdk({
      sessionManagers: [],
      createOptions: [],
      finalText: "",
      event: {
        type: "message",
        message: {
          role: "assistant",
          content: [],
          stopReason: "error",
          errorMessage: "Request timed out.",
        },
      },
    }),
  });

  await assert.rejects(() => worker.runRelease({
    prompt: "release",
    timeout_ms: 5_000,
  }), /PI_AGENT_ERROR: Request timed out\./);
});

test("pi sdk worker rejects empty session id before reporting stream session", async () => {
  let streamReported = false;
  const worker = new PiSdkSoftwareDevWorker({
    workingDirectory: "/repo",
    loader: async () => ({
      SessionManager: fakePiSessionManagers(),
      async createAgentSession() {
        return {
          session: {
            sessionId: "",
            subscribe() {
              return () => {};
            },
            async prompt() {},
            dispose() {},
          },
        };
      },
    }),
  });

  await assert.rejects(() => worker.runVerification({
    pr_number: 1,
    pr_url: "https://github.test/pull/1",
    expected_fixture_path: "fixture.json",
    prompt: "verify",
    timeout_ms: 1,
    on_stream_session_started: async () => {
      streamReported = true;
    },
  }), /HOST_SDK_CONFIG_INVALID/);
  assert.equal(streamReported, false);
});

test("pi sdk worker ignores retrying agent_end events before final assistant text", async () => {
  const worker = new PiSdkSoftwareDevWorker({
    workingDirectory: "/repo",
    loader: async () => ({
      SessionManager: fakePiSessionManagers(),
      async createAgentSession() {
        return {
          session: {
            sessionId: "pi-session-retry",
            subscribe(next: (event: unknown) => void) {
              this.listener = next;
              return () => {
                this.listener = undefined;
              };
            },
            async prompt() {
              this.listener?.({
                type: "agent_end",
                willRetry: true,
                messages: [],
              });
              this.listener?.({
                type: "agent_end",
                willRetry: false,
                messages: [{
                  role: "assistant",
                  content: [{ type: "text", text: "final after retry" }],
                }],
              });
            },
            dispose() {},
            listener: undefined as ((event: unknown) => void) | undefined,
          },
        };
      },
    }),
  });

  const result = await worker.runVerification({
    pr_number: 1,
    pr_url: "https://github.test/pull/1",
    expected_fixture_path: "fixture.json",
    prompt: "verify",
    role_name: "pr_verifier",
    role: {
      run_mode: "background_child",
      agent: "review",
      model: "gpt-5",
      load_skills: [],
      timeout_seconds: 5,
    },
    timeout_ms: 5_000,
  });

  assert.equal(result.final_response, "final after retry");
});

test("pi sdk worker cleans up subscription and session on timeout", async () => {
  let unsubscribeCalls = 0;
  let disposeCalls = 0;
  const worker = new PiSdkSoftwareDevWorker({
    workingDirectory: "/repo",
    loader: async () => ({
      SessionManager: fakePiSessionManagers(),
      async createAgentSession() {
        return {
          session: {
            sessionId: "pi-session-timeout",
            subscribe() {
              return () => {
                unsubscribeCalls += 1;
              };
            },
            async prompt() {},
            dispose() {
              disposeCalls += 1;
            },
          },
        };
      },
    }),
  });

  await assert.rejects(() => worker.runVerification({
    pr_number: 1,
    pr_url: "https://github.test/pull/1",
    expected_fixture_path: "fixture.json",
    prompt: "verify",
    role_name: "pr_verifier",
    role: {
      run_mode: "background_child",
      agent: "review",
      model: "gpt-5",
      load_skills: [],
      timeout_seconds: 5,
    },
    timeout_ms: 1,
  }), /PI_CREDENTIAL_MISSING/);
  assert.equal(unsubscribeCalls, 1);
  assert.equal(disposeCalls, 2);
});

test("pi sdk worker preserves timeout error when timeout cleanup throws", async () => {
  const worker = new PiSdkSoftwareDevWorker({
    workingDirectory: "/repo",
    loader: async () => ({
      SessionManager: fakePiSessionManagers(),
      async createAgentSession() {
        return {
          session: {
            sessionId: "pi-session-timeout",
            subscribe() {
              return () => {};
            },
            async prompt() {},
            dispose() {
              throw new Error("cleanup failed");
            },
          },
        };
      },
    }),
  });

  await assert.rejects(() => worker.runVerification({
    pr_number: 1,
    pr_url: "https://github.test/pull/1",
    expected_fixture_path: "fixture.json",
    prompt: "verify",
    role_name: "pr_verifier",
    role: {
      run_mode: "background_child",
      agent: "review",
      model: "gpt-5",
      load_skills: [],
      timeout_seconds: 5,
    },
    timeout_ms: 1,
  }), /PI_CREDENTIAL_MISSING/);
});

test("pi sdk worker does not prompt when subscribe throws", async () => {
  let promptCalls = 0;
  const worker = new PiSdkSoftwareDevWorker({
    workingDirectory: "/repo",
    loader: async () => ({
      SessionManager: fakePiSessionManagers(),
      async createAgentSession() {
        return {
          session: {
            sessionId: "pi-session-subscribe-failure",
            subscribe() {
              throw new Error("subscribe failed");
            },
            async prompt() {
              promptCalls += 1;
            },
            dispose() {},
          },
        };
      },
    }),
  });

  await assert.rejects(() => worker.runVerification({
    pr_number: 1,
    pr_url: "https://github.test/pull/1",
    expected_fixture_path: "fixture.json",
    prompt: "verify",
    role_name: "pr_verifier",
    role: {
      run_mode: "background_child",
      agent: "review",
      model: "gpt-5",
      load_skills: [],
      timeout_seconds: 5,
    },
    timeout_ms: 5_000,
  }), /subscribe failed/);
  assert.equal(promptCalls, 0);
});

test("pi sdk worker rejects malformed model registry for qualified model", async () => {
  const worker = new PiSdkSoftwareDevWorker({
    workingDirectory: "/repo",
    loader: async () => ({
      SessionManager: fakePiSessionManagers(),
      ModelRegistry: {
        create() {
          return {};
        },
      },
      async createAgentSession() {
        return {
          session: {
            sessionId: "pi-session-1",
            subscribe() {
              return () => {};
            },
            async prompt() {},
            dispose() {},
          },
        };
      },
    }),
  });

  await assert.rejects(() => worker.runImplementation({
    issue_number: 1,
    issue_url: "https://github.test/issues/1",
    repo: "owner/repo",
    branch: "northstar/1",
    fixture_path: "fixture.json",
    fixture_content: "{}",
    prompt: "implement",
    role_name: "issue_worker",
    role: {
      run_mode: "background_child",
      agent: "build",
      model: "openai/gpt-5",
      load_skills: [],
      timeout_seconds: 5,
    },
  }), /HOST_SDK_CONFIG_INVALID/);
});

test("pi sdk worker rejects invalid sdk shape", async () => {
  const worker = new PiSdkSoftwareDevWorker({
    workingDirectory: "/repo",
    loader: async () => ({}),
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

test("codex sdk worker supports release execution from repo root", async () => {
  let workingDirectory = "";
  const worker = new CodexSdkSoftwareDevWorker({
    workingDirectory: "/repo",
    loader: async () => ({
      Codex: class {
        startThread(options: Record<string, unknown>) {
          workingDirectory = String(options.workingDirectory);
          return {
            id: "codex-root",
            async run() {
              return { finalResponse: "released" };
            },
          };
        }
      },
    }),
  });

  const result = await worker.runRelease({
    prompt: "release",
    worktree_path: "/repo/.northstar/runtime/worktrees/issue-1",
  });

  assert.equal(workingDirectory, "/repo");
  assert.equal(result.root_session_id, "codex-root");
  assert.equal(result.child_run_id, "codex-root:release");
  assert.equal(result.final_response, "released");
});

test("opencode sdk worker supports release execution from repo root", async () => {
  let createDirectory = "";
  let promptDirectory = "";
  const worker = new OpenCodeSdkSoftwareDevWorker({
    workingDirectory: "/repo",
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
              return { data: { info: { id: "opencode-message" }, parts: [{ text: "released" }] } };
            },
          },
        },
      }),
    }),
  });

  const result = await worker.runRelease({
    prompt: "release",
    worktree_path: "/repo/.northstar/runtime/worktrees/issue-1",
  });

  assert.equal(createDirectory, "/repo");
  assert.equal(promptDirectory, "/repo");
  assert.equal(result.root_session_id, "opencode-root");
  assert.equal(result.child_run_id, "opencode-message");
  assert.equal(result.final_response, "released");
});

test("pi sdk worker supports release execution from repo root", async () => {
  const sessionManagers: Array<{ cwd: string }> = [];
  const forkedSessions: Array<{ sourcePath: string; targetCwd: string; parentSession?: string }> = [];
  const createOptions: Record<string, unknown>[] = [];
  const rootSessionFile = createPiSessionFile("pi-root-session");
  const worker = new PiSdkSoftwareDevWorker({
    workingDirectory: "/repo",
    loader: async () => fakePiSdk({
      sessionManagers,
      forkedSessions,
      createOptions,
      finalText: "released",
      rootSessionFile,
    }),
  });

  const result = await worker.runRelease({
    prompt: "release",
    worktree_path: "/repo/.northstar/runtime/worktrees/issue-1",
  });

  assert.deepEqual(sessionManagers, [{ cwd: "/repo" }]);
  assert.deepEqual(forkedSessions, [{
    sourcePath: rootSessionFile,
    targetCwd: "/repo",
    parentSession: rootSessionFile,
  }]);
  assert.equal(createOptions[0].cwd, "/repo");
  assert.equal("thinkingLevel" in createOptions[0], false);
  assert.equal(createOptions[1].cwd, "/repo");
  assert.equal("thinkingLevel" in createOptions[1], false);
  assert.equal(result.root_session_id, "pi-root-session");
  assert.equal(result.child_run_id, "pi-child-session");
  assert.equal(result.final_response, "released");
});

function fakePiSessionManagers(rootSessionFile = createPiSessionFile("pi-root-session")) {
  return {
    create() {
      return {
        id: "pi-root-session",
        getSessionId() {
          return "pi-root-session";
        },
        getSessionFile() {
          return rootSessionFile;
        },
      };
    },
    open() {
      return {
        id: "pi-open-session",
        getSessionId() {
          return "pi-open-session";
        },
        getSessionFile() {
          return rootSessionFile;
        },
      };
    },
    forkFrom() {
      return {
        id: "pi-child-session",
        getSessionId() {
          return "pi-child-session";
        },
        getSessionFile() {
          return "/home/test/.pi/agent/sessions/pi-child-session.jsonl";
        },
      };
    },
  };
}

function fakePiSdk(input: {
  sessionManagers: Array<{ cwd: string }>;
  forkedSessions?: Array<{ sourcePath: string; targetCwd: string; parentSession?: string }>;
  createOptions: Record<string, unknown>[];
  prompts?: Array<{ sessionId: string; prompt: string }>;
  finalText: string;
  model?: { id: string; provider: string };
  rootSessionFile?: string;
  onRootSessionCreated?: () => void;
  event?: unknown;
  compactions?: Array<{ branchFromId: string | null; summary: string; details: unknown }>;
}) {
  const rootSessionFile = input.rootSessionFile ?? createPiSessionFile("pi-root-session");
  return {
    SessionManager: {
      create(cwd: string) {
        input.sessionManagers.push({ cwd });
        input.onRootSessionCreated?.();
        return {
          cwd,
          id: "pi-root-session",
          sessionFile: rootSessionFile,
          getSessionId() {
            return "pi-root-session";
          },
          getSessionFile() {
            return rootSessionFile;
          },
        };
      },
      open(path: string, _sessionDir?: string, cwdOverride?: string) {
        return {
          cwd: cwdOverride,
          id: "pi-open-session",
          sessionFile: path,
          getLeafId() {
            return "pi-leaf";
          },
          branchWithSummary(branchFromId: string | null, summary: string, details: unknown) {
            input.compactions?.push({ branchFromId, summary, details });
            return "pi-compacted-leaf";
          },
          getSessionId() {
            return "pi-open-session";
          },
          getSessionFile() {
            return path;
          },
        };
      },
      forkFrom(sourcePath: string, targetCwd: string, _sessionDir?: string, options?: { parentSession?: string }) {
        input.forkedSessions?.push({ sourcePath, targetCwd, parentSession: options?.parentSession });
        return {
          cwd: targetCwd,
          id: "pi-child-session",
          sessionFile: "/home/test/.pi/agent/sessions/pi-child-session.jsonl",
          parentSession: options?.parentSession,
          getSessionId() {
            return "pi-child-session";
          },
          getSessionFile() {
            return "/home/test/.pi/agent/sessions/pi-child-session.jsonl";
          },
        };
      },
    },
    AuthStorage: {
      create() {
        return { kind: "auth-storage" };
      },
    },
    ModelRegistry: {
      create(authStorage: unknown) {
        if (!authStorage) {
          throw new Error("fake Pi SDK ModelRegistry.create requires authStorage");
        }
        return {
          authStorage,
          find(provider: string, modelId: string) {
            if (!input.model) return undefined;
            return input.model.provider === provider && input.model.id === modelId ? input.model : undefined;
          },
        };
      },
    },
    getAgentDir() {
      return "/home/test/.pi/agent";
    },
    async createAgentSession(options: Record<string, unknown>) {
      input.createOptions.push(options);
      let listener: ((event: unknown) => void) | undefined;
      const sessionId = (options.sessionManager as { getSessionId?: () => string })?.getSessionId?.() ?? "pi-session-1";
      return {
        session: {
          sessionId,
          subscribe(next: (event: unknown) => void) {
            listener = next;
            return () => {
              listener = undefined;
            };
          },
          async prompt(prompt: string) {
            input.prompts?.push({ sessionId, prompt });
            listener?.(input.event ?? {
              type: "agent_end",
              willRetry: false,
              messages: [{
                role: "assistant",
                content: input.finalText
                  ? [{ type: "text", text: input.finalText }]
                  : [],
              }],
            });
          },
          dispose() {},
        },
      };
    },
  };
}

function createPiSessionFile(sessionId: string, content = piSessionHeader(sessionId)): string {
  const dir = mkdtempSync(join(tmpdir(), "northstar-pi-sdk-worker-"));
  const file = join(dir, `${sessionId}.jsonl`);
  writeFileSync(file, content);
  return file;
}

function missingPiSessionFile(sessionId: string): string {
  const dir = mkdtempSync(join(tmpdir(), "northstar-pi-sdk-worker-"));
  return join(dir, `${sessionId}.jsonl`);
}

function piSessionHeader(sessionId: string): string {
  return `${JSON.stringify({
    type: "session",
    version: 3,
    id: sessionId,
    timestamp: "2026-06-07T00:00:00.000Z",
    cwd: "/repo",
  })}\n`;
}
