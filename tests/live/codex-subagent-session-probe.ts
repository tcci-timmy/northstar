import {
  collectIdCandidates,
  importProbePackage,
  isRecord,
  numberFromEnv,
  uniqueIdCandidates,
  writeReport,
  type IdCandidate,
} from "./session-probe-utils.ts";

interface CodexConstructor {
  new(options?: { config?: Record<string, unknown> }): {
    startThread(options?: Record<string, unknown>): CodexThread;
  };
}

interface CodexThread {
  readonly id: string | null;
  runStreamed(input: string, options?: { signal?: AbortSignal }): Promise<{ events: AsyncIterable<unknown> }>;
}

const prompt = process.env.NORTHSTAR_CODEX_SUBAGENT_PROMPT ?? [
  "This is a read-only probe for Codex SDK streamed event metadata.",
  "Spawn one explorer subagent to inspect package.json and one reviewer subagent to inspect src/adapters/host/codex-worker.ts.",
  "Do not edit files.",
  "Wait for both subagents, close them when complete, then summarize each result in two short bullets.",
].join("\n");

async function main(): Promise<void> {
  if (process.env.NORTHSTAR_CODEX_SUBAGENT_PROBE !== "1") {
    console.log(JSON.stringify({
      skipped: true,
      reason: "Set NORTHSTAR_CODEX_SUBAGENT_PROBE=1 to run the live Codex subagent session probe.",
    }, null, 2));
    return;
  }

  const sdk = await importProbePackage<{ Codex?: CodexConstructor }>("@openai/codex-sdk");
  if (typeof sdk.Codex !== "function") {
    throw new Error("HOST_SDK_CONFIG_INVALID: @openai/codex-sdk did not export Codex");
  }

  const timeoutMs = numberFromEnv("NORTHSTAR_CODEX_SUBAGENT_PROBE_TIMEOUT_MS", 300_000);
  const abort = new AbortController();
  const timeout = setTimeout(() => abort.abort(), timeoutMs);
  const eventTypes = new Map<string, number>();
  const events: unknown[] = [];
  const candidates: IdCandidate[] = [];
  let rootThreadId: string | null = null;
  let finalResponse = "";

  try {
    const codex = new sdk.Codex({
      config: {
        agents: {
          max_threads: numberFromEnv("NORTHSTAR_CODEX_SUBAGENT_MAX_THREADS", 3),
          max_depth: 1,
        },
      },
    });
    const thread = codex.startThread({
      workingDirectory: process.env.NORTHSTAR_CODEX_SUBAGENT_WORKDIR ?? process.cwd(),
      skipGitRepoCheck: process.env.NORTHSTAR_CODEX_SUBAGENT_SKIP_GIT_CHECK === "1",
      sandboxMode: "read-only",
      ...(process.env.NORTHSTAR_CODEX_SUBAGENT_MODEL ? { model: process.env.NORTHSTAR_CODEX_SUBAGENT_MODEL } : {}),
      ...(process.env.NORTHSTAR_CODEX_SUBAGENT_REASONING ? { modelReasoningEffort: process.env.NORTHSTAR_CODEX_SUBAGENT_REASONING } : {}),
    });
    const streamed = await thread.runStreamed(prompt, { signal: abort.signal });
    for await (const event of streamed.events) {
      events.push(event);
      const type = eventType(event);
      eventTypes.set(type, (eventTypes.get(type) ?? 0) + 1);
      if (isRecord(event) && event.type === "thread.started" && typeof event.thread_id === "string") {
        rootThreadId = event.thread_id;
      }
      collectIdCandidates(event, "$", candidates);
      if (isRecord(event) && event.type === "item.completed" && isRecord(event.item) && event.item.type === "agent_message" && typeof event.item.text === "string") {
        finalResponse = event.item.text;
      }
    }
    rootThreadId ??= thread.id;
  } finally {
    clearTimeout(timeout);
  }

  const uniqueCandidates = uniqueIdCandidates(candidates);
  const sessionCandidates = uniqueCandidates.filter((candidate) => !candidate.path.endsWith(".item.id"));
  const itemCandidates = uniqueCandidates.filter((candidate) => candidate.path.endsWith(".item.id"));
  const childCandidates = sessionCandidates.filter((candidate) => candidate.value !== rootThreadId);
  const report = {
    skipped: false,
    rootThreadId,
    hasDistinctChildCandidate: childCandidates.length > 0,
    childCandidates,
    sessionCandidates,
    itemCandidates,
    eventTypeCounts: Object.fromEntries([...eventTypes.entries()].sort(([a], [b]) => a.localeCompare(b))),
    idCandidates: uniqueCandidates,
    eventCount: events.length,
    finalResponsePreview: finalResponse.slice(0, 1000),
    rawEvents: process.env.NORTHSTAR_CODEX_SUBAGENT_INCLUDE_RAW_EVENTS === "1" ? events : undefined,
  };

  await writeReport(process.env.NORTHSTAR_CODEX_SUBAGENT_PROBE_OUT, report);
  console.log(JSON.stringify(report, null, 2));

  if (process.env.NORTHSTAR_CODEX_SUBAGENT_REQUIRE_CHILD_ID === "1" && childCandidates.length === 0) {
    throw new Error("CODEX_SUBAGENT_CHILD_ID_NOT_OBSERVED");
  }
}

function eventType(value: unknown): string {
  return isRecord(value) && typeof value.type === "string" ? value.type : "unknown";
}

await main();
