import {
  collectIdCandidates,
  importProbePackage,
  isRecord,
  numberFromEnv,
  uniqueIdCandidates,
  withTimeout,
  writeReport,
  type IdCandidate,
} from "./session-probe-utils.ts";

interface OpenCodeSdk {
  createOpencode?: (options?: Record<string, unknown>) => Promise<{
    client: OpenCodeClient;
    server?: { close(): void };
  }>;
}

interface OpenCodeClient {
  session?: {
    create?: (options: Record<string, unknown>) => Promise<unknown>;
    fork?: (options: Record<string, unknown>) => Promise<unknown>;
    prompt?: (options: Record<string, unknown>) => Promise<unknown>;
    children?: (options: Record<string, unknown>) => Promise<unknown>;
  };
}

async function main(): Promise<void> {
  if (process.env.NORTHSTAR_OPENCODE_SESSION_PROBE !== "1") {
    console.log(JSON.stringify({
      skipped: true,
      reason: "Set NORTHSTAR_OPENCODE_SESSION_PROBE=1 to run the live OpenCode root/child session probe.",
    }, null, 2));
    return;
  }

  const sdk = await importProbePackage<OpenCodeSdk>("@opencode-ai/sdk");
  if (typeof sdk.createOpencode !== "function") {
    throw new Error("HOST_SDK_CONFIG_INVALID: @opencode-ai/sdk did not export createOpencode");
  }

  const timeoutMs = numberFromEnv("NORTHSTAR_OPENCODE_SESSION_PROBE_TIMEOUT_MS", 180_000);
  const port = numberFromEnv("NORTHSTAR_OPENCODE_SESSION_PROBE_PORT", 41997);
  const workingDirectory = process.env.NORTHSTAR_OPENCODE_SESSION_PROBE_WORKDIR ?? process.cwd();
  const prompt = process.env.NORTHSTAR_OPENCODE_SESSION_PROBE_PROMPT ??
    "Read-only probe. Inspect package.json and reply exactly: northstar opencode session probe ok";
  const candidates: IdCandidate[] = [];
  let server: { close(): void } | undefined;

  try {
    const opened = await withTimeout(sdk.createOpencode({
      port,
      timeout: 15_000,
      config: { logLevel: "ERROR" },
    }), timeoutMs, "OpenCode createOpencode");
    server = opened.server;
    const session = opened.client.session;
    if (!session?.create || !session.fork || !session.prompt) {
      throw new Error("HOST_SDK_CONFIG_INVALID: OpenCode SDK missing session.create/fork/prompt");
    }

    const rootResponse = await withTimeout(session.create({
      body: { title: "northstar opencode root child session probe", agent: process.env.NORTHSTAR_OPENCODE_SESSION_PROBE_AGENT ?? "build" },
      query: { directory: workingDirectory },
    }), timeoutMs, "OpenCode root session create");
    collectIdCandidates(rootResponse, "$.rootResponse", candidates);
    const rootSessionId = responseId(rootResponse, "OpenCode root session create");

    const childResponse = await withTimeout(session.fork({
      path: { id: rootSessionId },
      query: { directory: workingDirectory },
      body: {},
    }), timeoutMs, "OpenCode child session fork");
    collectIdCandidates(childResponse, "$.childResponse", candidates);
    const childSessionId = responseId(childResponse, "OpenCode child session fork");

    let childrenResponse: unknown;
    if (session.children) {
      childrenResponse = await withTimeout(session.children({
        path: { id: rootSessionId },
        query: { directory: workingDirectory },
      }), timeoutMs, "OpenCode session children");
      collectIdCandidates(childrenResponse, "$.childrenResponse", candidates);
    }

    let promptResponse: unknown;
    if (process.env.NORTHSTAR_OPENCODE_SESSION_SKIP_PROMPT !== "1") {
      promptResponse = await withTimeout(session.prompt({
        path: { id: childSessionId },
        query: { directory: workingDirectory },
        body: { parts: [{ type: "text", text: prompt }] },
      }), timeoutMs, "OpenCode child prompt");
      collectIdCandidates(promptResponse, "$.promptResponse", candidates);
    }

    const report = {
      skipped: false,
      promptSkipped: process.env.NORTHSTAR_OPENCODE_SESSION_SKIP_PROMPT === "1",
      rootSessionId,
      childSessionId,
      hasDistinctChildSessionId: childSessionId !== rootSessionId,
      promptMessageId: nestedString(promptResponse, ["data", "info", "id"]) ?? nestedString(promptResponse, ["info", "id"]),
      idCandidates: uniqueIdCandidates(candidates),
      responses: process.env.NORTHSTAR_OPENCODE_SESSION_INCLUDE_RAW_RESPONSES === "1"
        ? { rootResponse, childResponse, childrenResponse, promptResponse }
        : undefined,
    };
    await writeReport(process.env.NORTHSTAR_OPENCODE_SESSION_PROBE_OUT, report);
    console.log(JSON.stringify(report, null, 2));

    if (process.env.NORTHSTAR_OPENCODE_SESSION_REQUIRE_CHILD_ID === "1" && childSessionId === rootSessionId) {
      throw new Error("OPENCODE_CHILD_SESSION_ID_NOT_DISTINCT");
    }
  } finally {
    server?.close();
  }
}

function responseId(response: unknown, label: string): string {
  const id = nestedString(response, ["data", "id"]) ?? nestedString(response, ["id"]);
  if (!id) throw new Error(`${label} response missing id`);
  return id;
}

function nestedString(value: unknown, path: string[]): string | undefined {
  let current = value;
  for (const key of path) {
    if (!isRecord(current)) return undefined;
    current = current[key];
  }
  return typeof current === "string" ? current : undefined;
}

await main();
