import type {
  SoftwareDevReleaseInput,
  SoftwareDevVerificationInput,
  SoftwareDevWorker,
  SoftwareDevWorkerInput,
  SoftwareDevWorkerResult,
} from "../../orchestrator/software-dev-driver.ts";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { buildCapabilityReport, parseHostModelReference, type HostCapabilityName } from "./capabilities.ts";
import { applyRoleSkillsToPrompt } from "./skill-loader.ts";
import { piLoader } from "./sdk-loaders.ts";
import { resolveWorkerRunContext, withExecutionTimeout } from "./worker-execution.ts";

export class PiSdkSoftwareDevWorker implements SoftwareDevWorker {
  private readonly loader: () => Promise<unknown>;
  private readonly workingDirectory: string;
  private readonly implementationTimeoutMs: number;
  private readonly verificationTimeoutMs: number;

  constructor(options: {
    loader?: () => Promise<unknown>;
    workingDirectory: string;
    implementationTimeoutMs?: number;
    verificationTimeoutMs?: number;
  }) {
    this.loader = options.loader ?? piLoader;
    this.workingDirectory = options.workingDirectory;
    this.implementationTimeoutMs = options.implementationTimeoutMs ?? 300_000;
    this.verificationTimeoutMs = options.verificationTimeoutMs ?? 180_000;
  }

  async runImplementation(input: SoftwareDevWorkerInput): Promise<SoftwareDevWorkerResult> {
    return await this.run("implement", input, await resolveWorkerRunContext({
      input,
      fallbackTimeoutMs: this.implementationTimeoutMs,
      defaultWorkingDirectory: this.workingDirectory,
      useWorktreePath: true,
    }));
  }

  async runVerification(input: SoftwareDevVerificationInput): Promise<SoftwareDevWorkerResult> {
    return await this.run("verify", input, await resolveWorkerRunContext({
      input,
      fallbackTimeoutMs: this.verificationTimeoutMs,
      defaultWorkingDirectory: this.workingDirectory,
      useWorktreePath: true,
    }));
  }

  async runRelease(input: SoftwareDevReleaseInput): Promise<SoftwareDevWorkerResult> {
    return await this.run("release", input, await resolveWorkerRunContext({
      input,
      fallbackTimeoutMs: this.verificationTimeoutMs,
      defaultWorkingDirectory: this.workingDirectory,
      useWorktreePath: false,
    }));
  }

  private async run(
    role: "implement" | "verify" | "release",
    input: SoftwareDevWorkerInput | SoftwareDevVerificationInput | SoftwareDevReleaseInput,
    runContext: { timeoutMs: number; workingDirectory: string },
  ): Promise<SoftwareDevWorkerResult> {
    const { timeoutMs, workingDirectory } = runContext;
    const skillLoad = applyRoleSkillsToPrompt(input.prompt, input.role?.load_skills);
    const sdk = requirePiSdk(await this.loader());
    const modelResolution = resolvePiModel(sdk, input.role?.model);
    const startedAt = Date.now();
    let tokenUsage: NonNullable<SoftwareDevWorkerResult["telemetry"]>["tokenUsage"] | undefined;
    let cost: NonNullable<SoftwareDevWorkerResult["telemetry"]>["cost"] | undefined;
    let errorCount = 0;
    const rootSessionManager = sdk.SessionManager.create(workingDirectory);
    const rootResult = await sdk.createAgentSession(this.sessionOptions({
      cwd: workingDirectory,
      sessionManager: rootSessionManager,
      sdk,
      modelResolution,
    }));
    const rootSession = adaptPiSession(rootResult);
    const rootSessionFile = requireSessionFile(rootSessionManager);
    await ensurePersistedSessionHeader(rootSessionFile, rootSession.sessionId, workingDirectory, Math.min(timeoutMs, 500));
    const childSessionManager = sdk.SessionManager.forkFrom(rootSessionFile, workingDirectory, undefined, {
      parentSession: rootSessionFile,
    });
    safeDispose(rootSession);

    const result = await sdk.createAgentSession(this.sessionOptions({
      cwd: workingDirectory,
      sessionManager: childSessionManager,
      sdk,
      modelResolution,
    }));
    const session = adaptPiSession(result);
    await input.on_stream_session_started?.({
      stream_adapter: "pi",
      stream_session_id: session.sessionId,
      stream_root_session_id: rootSession.sessionId,
      stream_child_run_id: session.sessionId,
    });
    const promptRun = startPromptForFinalAssistantText(session, skillLoad.prompt, (event) => {
      const usage = extractTokenUsage(event);
      if (usage.tokenUsage) tokenUsage = usage.tokenUsage;
      if (usage.cost) cost = usage.cost;
      if (extractAgentErrorMessage(event)) errorCount += 1;
    });
    let finalResponse: string;
    try {
      finalResponse = await withExecutionTimeout({
        operation: promptRun.promise,
        timeoutMs,
        timeoutMessage: `PI_CREDENTIAL_MISSING: Pi ${role} worker timed out or could not authenticate`,
        onTimeout: promptRun.cleanup,
      });
    } finally {
      promptRun.cleanup();
    }
    if (!finalResponse) {
      throw new Error("PI_EMPTY_FINAL_RESPONSE: Pi worker did not produce final assistant text");
    }

    return {
      root_session_id: rootSession.sessionId,
      child_run_id: session.sessionId,
      session_id: session.sessionId,
      final_response: finalResponse,
      shell_fallbacks: 0,
      telemetry: {
        durationMs: Math.max(0, Date.now() - startedAt),
        errorCount,
        ...(tokenUsage ? { tokenUsage } : {}),
        ...(cost ? { cost } : {}),
      },
      capability_report: buildCapabilityReport({
        host: "pi",
        defaulted: [
          ...modelResolution.defaulted,
          ...(input.role?.agent ? ["agent" as const] : []),
        ],
        applied: [
          ...modelResolution.applied,
          ...(skillLoad.loaded.length > 0 ? ["load_skills" as const] : []),
        ],
        unsupported: [
          ...modelResolution.unsupported,
          ...(skillLoad.missing.length > 0 ? ["load_skills" as const] : []),
        ],
      }),
    };
  }

  private sessionOptions(input: {
    cwd: string;
    sessionManager: unknown;
    sdk: PiSdkAdapter;
    modelResolution: ReturnType<typeof resolvePiModel>;
  }): Record<string, unknown> {
    return {
      cwd: input.cwd,
      sessionManager: input.sessionManager,
      ...(input.sdk.getAgentDir ? { agentDir: input.sdk.getAgentDir() } : {}),
      ...(input.modelResolution.authStorage ? { authStorage: input.modelResolution.authStorage } : {}),
      ...(input.modelResolution.modelRegistry ? { modelRegistry: input.modelResolution.modelRegistry } : {}),
      ...(input.modelResolution.model ? { model: input.modelResolution.model } : {}),
    };
  }
}

interface PiSdkAdapter {
  SessionManager: {
    create(cwd: string): PiSessionManagerAdapter;
    open(path: string, sessionDir?: string, cwdOverride?: string): PiSessionManagerAdapter;
    forkFrom(sourcePath: string, targetCwd: string, sessionDir?: string, options?: { parentSession?: string }): PiSessionManagerAdapter;
  };
  AuthStorage?: {
    create(): unknown;
  };
  ModelRegistry?: {
    create(authStorage?: unknown): {
      find(provider: string, modelId: string): unknown;
    };
  };
  getAgentDir?: () => string;
  createAgentSession(options: Record<string, unknown>): Promise<unknown>;
}

interface PiSessionManagerAdapter {
  getSessionId(): string;
  getSessionFile(): string | undefined;
}

interface PiSessionAdapter {
  sessionId: string;
  sessionFile?: string;
  isStreaming: boolean;
  subscribe(next: (event: unknown) => void): () => void;
  prompt(prompt: string): Promise<void>;
  steer(prompt: string): Promise<void>;
  followUp(prompt: string): Promise<void>;
  abort(): Promise<void>;
  dispose(): void;
}

export function requirePiSdk(raw: unknown): PiSdkAdapter {
  const sdk = raw as Partial<PiSdkAdapter>;
  if (
    typeof sdk.SessionManager?.create !== "function"
    || typeof sdk.SessionManager?.open !== "function"
    || typeof sdk.SessionManager?.forkFrom !== "function"
    || typeof sdk.createAgentSession !== "function"
  ) {
    throw new Error("HOST_SDK_CONFIG_INVALID: Pi SDK missing SessionManager.create, SessionManager.open, SessionManager.forkFrom, or createAgentSession");
  }
  return sdk as PiSdkAdapter;
}

function requireSessionFile(sessionManager: PiSessionManagerAdapter): string {
  const sessionFile = sessionManager.getSessionFile();
  if (!sessionFile) {
    throw new Error("HOST_SDK_CONFIG_INVALID: Pi SDK root session manager did not provide a persisted session file");
  }
  return sessionFile;
}

async function ensurePersistedSessionHeader(sessionFile: string, sessionId: string, cwd: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + Math.max(1, timeoutMs);
  let lastState: "missing" | "empty" | "invalid" = "missing";
  let lastError = "session file was not readable";
  do {
    const state = await readSessionHeaderState(sessionFile);
    if (state.ready) return;
    lastState = state.state;
    lastError = state.error;
    if (state.state === "invalid") break;
    await delay(25);
  } while (Date.now() < deadline);

  if (lastState === "missing" || lastState === "empty") {
    await mkdir(dirname(sessionFile), { recursive: true });
    await writeFile(sessionFile, `${JSON.stringify({
      type: "session",
      version: 3,
      id: sessionId,
      timestamp: new Date().toISOString(),
      cwd,
    })}\n`);
    const state = await readSessionHeaderState(sessionFile);
    if (state.ready) return;
    lastError = state.error;
  }

  throw new Error(`HOST_SDK_CONFIG_INVALID: Pi SDK root session file was not ready for fork: ${sessionFile} (${lastError})`);
}

async function readSessionHeaderState(sessionFile: string): Promise<
  | { ready: true }
  | { ready: false; state: "missing" | "empty" | "invalid"; error: string }
> {
  try {
    const firstLine = (await readFile(sessionFile, "utf8")).split(/\r?\n/, 1)[0]?.trim();
    if (!firstLine) return { ready: false, state: "empty", error: "session file was empty" };
    try {
      const header = JSON.parse(firstLine) as { type?: unknown };
      if (header.type === "session") return { ready: true };
      return { ready: false, state: "invalid", error: "session header was not a session record" };
    } catch (error) {
      return { ready: false, state: "invalid", error: error instanceof Error ? error.message : String(error) };
    }
  } catch (error) {
    const nodeError = error as { code?: unknown; message?: unknown };
    if (nodeError.code === "ENOENT") {
      return { ready: false, state: "missing", error: String(nodeError.message ?? "session file was missing") };
    }
    return { ready: false, state: "invalid", error: error instanceof Error ? error.message : String(error) };
  }
}

export function adaptPiSession(raw: unknown): PiSessionAdapter {
  const session = (raw as { session?: Partial<PiSessionAdapter> }).session;
  if (
    !session
    || typeof session.sessionId !== "string"
    || session.sessionId.length === 0
    || typeof session.subscribe !== "function"
    || typeof session.prompt !== "function"
  ) {
    throw new Error("HOST_SDK_CONFIG_INVALID: Pi SDK agent session response missing session APIs");
  }
  return {
    get sessionId() { return session.sessionId!; },
    get sessionFile() { return session.sessionFile; },
    get isStreaming() { return session.isStreaming === true; },
    subscribe: session.subscribe.bind(session),
    prompt: session.prompt.bind(session),
    steer: bindPiSessionMethod(session, "steer"),
    followUp: bindPiSessionMethod(session, "followUp"),
    abort: bindPiSessionMethod(session, "abort", async () => {}),
    dispose: typeof session.dispose === "function" ? session.dispose.bind(session) : () => {},
  };
}

function bindPiSessionMethod(
  session: Partial<PiSessionAdapter>,
  method: "steer" | "followUp" | "abort",
  fallback?: () => Promise<void>,
): (prompt?: string) => Promise<void> {
  const candidate = session[method];
  if (typeof candidate === "function") return candidate.bind(session);
  if (fallback) return fallback;
  return async () => {
    throw new Error(`HOST_SDK_CONFIG_INVALID: Pi SDK agent session missing ${method}`);
  };
}

function resolvePiModel(
  sdk: PiSdkAdapter,
  roleModel: string | undefined,
): {
  model?: unknown;
  authStorage?: unknown;
  modelRegistry?: unknown;
  applied: HostCapabilityName[];
  defaulted: HostCapabilityName[];
  unsupported: HostCapabilityName[];
} {
  const reference = parseHostModelReference(roleModel);
  if (!reference?.provider) {
    return { defaulted: ["model"], applied: [], unsupported: [] };
  }

  if (sdk.ModelRegistry && typeof sdk.ModelRegistry.create !== "function") {
    throw new Error("HOST_SDK_CONFIG_INVALID: Pi SDK ModelRegistry missing create");
  }
  const authStorage = typeof sdk.AuthStorage?.create === "function" ? sdk.AuthStorage.create() : undefined;
  const registry = sdk.ModelRegistry?.create(authStorage);
  if (registry && typeof registry.find !== "function") {
    throw new Error("HOST_SDK_CONFIG_INVALID: Pi SDK ModelRegistry missing find");
  }
  const model = registry?.find(reference.provider, reference.modelId);
  if (model) {
    return { model, authStorage, modelRegistry: registry, applied: ["model"], defaulted: [], unsupported: [] };
  }
  return { applied: [], defaulted: [], unsupported: ["model"] };
}

function startPromptForFinalAssistantText(session: PiSessionAdapter, prompt: string, onEvent?: (event: unknown) => void): {
  promise: Promise<string>;
  cleanup: () => void;
} {
  let unsubscribe: (() => void) | undefined;
  let cleanedUp = false;
  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    unsubscribe?.();
    safeDispose(session);
  };
  try {
    let resolveFinalText: (text: string) => void = () => {};
    let rejectFinalText: (error: Error) => void = () => {};
    const finalTextOrError = new Promise<string>((resolve, reject) => {
      resolveFinalText = resolve;
      rejectFinalText = reject;
    });
    unsubscribe = session.subscribe((event) => {
      onEvent?.(event);
      const errorMessage = extractAgentErrorMessage(event);
      if (errorMessage) {
        rejectFinalText(new Error(`PI_AGENT_ERROR: ${errorMessage}`));
        return;
      }
      const text = extractFinalAssistantText(event);
      if (text !== undefined) resolveFinalText(text);
    });
    const promptSent = Promise.resolve().then(() => session.prompt(prompt));
    return {
      promise: Promise.all([promptSent, finalTextOrError]).then(([, text]) => text),
      cleanup,
    };
  } catch (error) {
    return {
      promise: Promise.reject(error),
      cleanup,
    };
  }
}

function extractTokenUsage(event: unknown): Pick<NonNullable<SoftwareDevWorkerResult["telemetry"]>, "tokenUsage" | "cost"> {
  const value = event as { usage?: unknown; message?: unknown; messages?: unknown; cost?: unknown };
  const candidates = [
    value.usage,
    value.cost !== undefined ? value : undefined,
    usageFromMessage(value.message),
    ...(Array.isArray(value.messages) ? value.messages.map(usageFromMessage) : []),
  ].filter((candidate): candidate is unknown => candidate !== undefined);
  for (const candidate of candidates) {
    const usage = normalizeTokenUsage(candidate);
    if (usage.tokenUsage || usage.cost) return usage;
  }
  return {};
}

function usageFromMessage(message: unknown): unknown {
  const value = message as { usage?: unknown; cost?: unknown } | undefined;
  if (!value) return undefined;
  return value.usage ?? (value.cost !== undefined ? value : undefined);
}

function normalizeTokenUsage(value: unknown): Pick<NonNullable<SoftwareDevWorkerResult["telemetry"]>, "tokenUsage" | "cost"> {
  const usage = objectValue(value);
  if (!usage) return {};
  const input = nonNegativeNumber(usage.input) ?? nonNegativeNumber(usage.inputTokens) ?? nonNegativeNumber(usage.input_tokens);
  const output = nonNegativeNumber(usage.output) ?? nonNegativeNumber(usage.outputTokens) ?? nonNegativeNumber(usage.output_tokens);
  const cache = objectValue(usage.cache);
  const cacheRead = nonNegativeNumber(usage.cacheRead) ?? nonNegativeNumber(usage.cache_read) ?? nonNegativeNumber(cache?.read);
  const cacheWrite = nonNegativeNumber(usage.cacheWrite) ?? nonNegativeNumber(usage.cache_write) ?? nonNegativeNumber(cache?.write);
  const explicitTotal = nonNegativeNumber(usage.total) ?? nonNegativeNumber(usage.totalTokens) ?? nonNegativeNumber(usage.total_tokens);
  const tokenUsage = input !== undefined || output !== undefined || cacheRead !== undefined || cacheWrite !== undefined || explicitTotal !== undefined
    ? {
        input: input ?? 0,
        output: output ?? 0,
        cacheRead: cacheRead ?? 0,
        cacheWrite: cacheWrite ?? 0,
        total: explicitTotal ?? (input ?? 0) + (output ?? 0) + (cacheRead ?? 0) + (cacheWrite ?? 0),
      }
    : undefined;
  const costRecord = objectValue(usage.cost);
  const estimatedUsd = nonNegativeNumber(costRecord?.total) ?? nonNegativeNumber(usage.cost) ?? nonNegativeNumber(usage.estimatedUsd) ?? nonNegativeNumber(usage.estimated_usd);
  return {
    ...(tokenUsage ? { tokenUsage } : {}),
    ...(estimatedUsd !== undefined ? { cost: { estimatedUsd, known: true } } : {}),
  };
}

function extractAgentErrorMessage(event: unknown): string | undefined {
  const value = event as { type?: unknown; message?: unknown; messages?: unknown; errorMessage?: unknown };
  const directMessageError = extractAssistantStopError(value.message);
  if (directMessageError) return directMessageError;

  if (Array.isArray(value.messages)) {
    for (let index = value.messages.length - 1; index >= 0; index -= 1) {
      const error = extractAssistantStopError(value.messages[index]);
      if (error) return error;
    }
  }

  if (typeof value.errorMessage === "string" && value.errorMessage.trim()) return value.errorMessage.trim();
  return undefined;
}

function extractAssistantStopError(message: unknown): string | undefined {
  const value = message as { stopReason?: unknown; errorMessage?: unknown } | undefined;
  if (value?.stopReason === "error" && typeof value.errorMessage === "string" && value.errorMessage.trim()) {
    return value.errorMessage.trim();
  }
  return undefined;
}

function extractFinalAssistantText(event: unknown): string | undefined {
  const value = event as { type?: unknown; messages?: unknown; willRetry?: unknown };
  if (value.type !== "agent_end" || !Array.isArray(value.messages)) return undefined;
  if (value.willRetry === true) return undefined;
  const assistantMessages = value.messages
    .filter((message): message is { role?: unknown; content?: unknown } => {
      return (message as { role?: unknown }).role === "assistant";
    });
  const lastAssistant = assistantMessages.at(-1);
  return extractMessageContentText(lastAssistant?.content).trim();
}

function objectValue(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function nonNegativeNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function extractMessageContentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      const value = part as { type?: unknown; text?: unknown };
      return value.type === "text" && typeof value.text === "string" ? value.text : "";
    })
    .filter(Boolean)
    .join("\n");
}

function safeDispose(session: Pick<PiSessionAdapter, "dispose">): void {
  try {
    session.dispose();
  } catch {
    // Cleanup must not mask worker timeout, auth, or SDK errors.
  }
}
