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

interface PiSdk {
  SessionManager?: {
    create?: (cwd: string, sessionDir?: string) => unknown;
  };
  createAgentSession?: (options: Record<string, unknown>) => Promise<unknown>;
  getAgentDir?: () => string;
}

interface PiSessionManager {
  raw: unknown;
  newSession?: (options?: { parentSession?: string }) => unknown;
  getSessionId?: () => string | undefined;
  getSessionFile?: () => string | undefined;
  getSessionDir?: () => string | undefined;
}

interface PiSession {
  sessionId: string;
  sessionFile?: string;
  subscribe(next: (event: unknown) => void): () => void;
  prompt(input: string): Promise<unknown>;
  dispose?(): void;
}

async function main(): Promise<void> {
  if (process.env.NORTHSTAR_PI_SESSION_PROBE !== "1") {
    console.log(JSON.stringify({
      skipped: true,
      reason: "Set NORTHSTAR_PI_SESSION_PROBE=1 to run the live Pi root/child session probe.",
    }, null, 2));
    return;
  }

  const sdk = await importProbePackage<PiSdk>("@earendil-works/pi-coding-agent");
  if (!sdk.SessionManager?.create || typeof sdk.createAgentSession !== "function") {
    throw new Error("HOST_SDK_CONFIG_INVALID: Pi SDK missing SessionManager.create/createAgentSession");
  }

  const timeoutMs = numberFromEnv("NORTHSTAR_PI_SESSION_PROBE_TIMEOUT_MS", 300_000);
  const workingDirectory = process.env.NORTHSTAR_PI_SESSION_PROBE_WORKDIR ?? process.cwd();
  const sessionDir = process.env.NORTHSTAR_PI_SESSION_PROBE_SESSION_DIR;
  const prompt = process.env.NORTHSTAR_PI_SESSION_PROBE_PROMPT ??
    "Read-only probe. Inspect package.json and reply exactly: northstar pi session probe ok";
  const candidates: IdCandidate[] = [];
  const events: unknown[] = [];
  let unsubscribe: (() => void) | undefined;
  let session: PiSession | undefined;

  const rootManager = adaptPiSessionManager(sdk.SessionManager.create(workingDirectory, sessionDir));
  if (!rootManager.newSession) throw new Error("HOST_SDK_CONFIG_INVALID: Pi root SessionManager missing newSession");
  rootManager.newSession();
  const rootSessionId = rootManager.getSessionId?.();
  const rootSessionFile = rootManager.getSessionFile?.();
  const rootSessionDir = rootManager.getSessionDir?.();
  if (!rootSessionId) throw new Error("HOST_SDK_CONFIG_INVALID: Pi root SessionManager missing session id");
  if (!rootSessionFile) throw new Error("HOST_SDK_CONFIG_INVALID: Pi root SessionManager missing session file");

  const childManager = adaptPiSessionManager(sdk.SessionManager.create(workingDirectory, rootSessionDir));
  if (!childManager.newSession) throw new Error("HOST_SDK_CONFIG_INVALID: Pi child SessionManager missing newSession");
  childManager.newSession({ parentSession: rootSessionFile });
  const childManagerSessionId = childManager.getSessionId?.();
  const childSessionFile = childManager.getSessionFile?.();
  if (!childManagerSessionId) throw new Error("HOST_SDK_CONFIG_INVALID: Pi child SessionManager missing session id");
  if (!childSessionFile) throw new Error("HOST_SDK_CONFIG_INVALID: Pi child SessionManager missing session file");

  if (process.env.NORTHSTAR_PI_SESSION_SKIP_AGENT === "1") {
    const report = {
      skipped: false,
      agentSkipped: true,
      rootSessionId,
      rootSessionFile,
      rootSessionDir,
      childManagerSessionId,
      childSessionFile,
      hasDistinctChildSessionId: childManagerSessionId !== rootSessionId,
    };
    await writeReport(process.env.NORTHSTAR_PI_SESSION_PROBE_OUT, report);
    console.log(JSON.stringify(report, null, 2));
    if (process.env.NORTHSTAR_PI_SESSION_REQUIRE_CHILD_ID === "1" && !report.hasDistinctChildSessionId) {
      throw new Error("PI_CHILD_SESSION_ID_NOT_DISTINCT");
    }
    return;
  }

  try {
    const createResponse = await withTimeout(sdk.createAgentSession({
      cwd: workingDirectory,
      agentDir: sdk.getAgentDir?.(),
      sessionManager: childManager.raw,
    }), timeoutMs, "Pi createAgentSession");
    collectIdCandidates(createResponse, "$.createAgentSession", candidates);
    session = adaptPiSession(createResponse);
    unsubscribe = session.subscribe((event) => {
      events.push(event);
      collectIdCandidates(event, `$.events[${events.length - 1}]`, candidates);
    });

    if (process.env.NORTHSTAR_PI_SESSION_SKIP_PROMPT === "1") {
      const report = {
        skipped: false,
        agentSkipped: false,
        promptSkipped: true,
        rootSessionId,
        rootSessionFile,
        rootSessionDir,
        childManagerSessionId,
        childSessionFile,
        agentSessionId: session.sessionId,
        agentSessionFile: session.sessionFile,
        hasDistinctChildSessionId: childManagerSessionId !== rootSessionId && session.sessionId !== rootSessionId,
        idCandidates: uniqueIdCandidates(candidates),
      };
      await writeReport(process.env.NORTHSTAR_PI_SESSION_PROBE_OUT, report);
      console.log(JSON.stringify(report, null, 2));
      if (process.env.NORTHSTAR_PI_SESSION_REQUIRE_CHILD_ID === "1" && !report.hasDistinctChildSessionId) {
        throw new Error("PI_CHILD_SESSION_ID_NOT_DISTINCT");
      }
      return;
    }

    const promptResult = await withTimeout(waitForPromptCompletion(session, prompt), timeoutMs, "Pi child prompt");
    collectIdCandidates(promptResult, "$.promptResult", candidates);

    const report = {
      skipped: false,
      rootSessionId,
      rootSessionFile,
      rootSessionDir,
      childManagerSessionId,
      childSessionFile,
      agentSessionId: session.sessionId,
      agentSessionFile: session.sessionFile,
      hasDistinctChildSessionId: childManagerSessionId !== rootSessionId && session.sessionId !== rootSessionId,
      idCandidates: uniqueIdCandidates(candidates),
      eventTypes: events.map((event) => isRecord(event) && typeof event.type === "string" ? event.type : "unknown"),
      events: process.env.NORTHSTAR_PI_SESSION_INCLUDE_RAW_EVENTS === "1" ? events : undefined,
    };
    await writeReport(process.env.NORTHSTAR_PI_SESSION_PROBE_OUT, report);
    console.log(JSON.stringify(report, null, 2));

    if (process.env.NORTHSTAR_PI_SESSION_REQUIRE_CHILD_ID === "1" && !report.hasDistinctChildSessionId) {
      throw new Error("PI_CHILD_SESSION_ID_NOT_DISTINCT");
    }
  } finally {
    unsubscribe?.();
    session?.dispose?.();
  }
}

function adaptPiSessionManager(raw: unknown): PiSessionManager {
  const manager = raw as Partial<PiSessionManager>;
  return {
    raw,
    newSession: typeof manager.newSession === "function" ? manager.newSession.bind(raw) : undefined,
    getSessionId: typeof manager.getSessionId === "function" ? manager.getSessionId.bind(raw) : undefined,
    getSessionFile: typeof manager.getSessionFile === "function" ? manager.getSessionFile.bind(raw) : undefined,
    getSessionDir: typeof manager.getSessionDir === "function" ? manager.getSessionDir.bind(raw) : undefined,
  };
}

function adaptPiSession(raw: unknown): PiSession {
  const session = isRecord(raw) && isRecord(raw.session) ? raw.session : raw;
  if (
    !isRecord(session) ||
    typeof session.sessionId !== "string" ||
    typeof session.subscribe !== "function" ||
    typeof session.prompt !== "function"
  ) {
    throw new Error("HOST_SDK_CONFIG_INVALID: Pi createAgentSession response missing session API");
  }
  return {
    sessionId: session.sessionId,
    sessionFile: typeof session.sessionFile === "string" ? session.sessionFile : undefined,
    subscribe: session.subscribe.bind(session) as PiSession["subscribe"],
    prompt: session.prompt.bind(session) as PiSession["prompt"],
    dispose: typeof session.dispose === "function" ? session.dispose.bind(session) as PiSession["dispose"] : undefined,
  };
}

async function waitForPromptCompletion(session: PiSession, prompt: string): Promise<unknown> {
  let finalEvent: unknown;
  const eventPromise = new Promise<unknown>((resolve) => {
    const unsubscribe = session.subscribe((event) => {
      if (isRecord(event) && event.type === "agent_end" && event.willRetry !== true) {
        finalEvent = event;
        unsubscribe();
        resolve(event);
      }
    });
  });
  await session.prompt(prompt);
  return finalEvent ?? await eventPromise;
}

await main();
