import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  AbortManagedTreeInput,
  ActivateManagedRootInput,
  CompactManagedSessionInput,
  CreateManagedRootInput,
  ForkManagedChildrenInput,
  InspectManagedTreeInput,
  ManagedAgentHostAdapter,
  ManagedHostChildHandle,
  ManagedHostSessionHandle,
  ManagedHostTreeObservation,
  ManagedHostTurnObservation,
  ManagedRootDecisionObservation,
  ManagedTaskResultObservation,
  ResumeManagedSessionInput,
  RunManagedChildTurnInput,
  RunManagedRootTurnInput,
} from "./managed-agent.ts";
import type {
  AgentProfileDefinition,
  ManagedHostCapabilityName,
  ManagedRunTelemetry,
  ManagedTask,
  RootDecision,
  TaskResult,
} from "../../types/managed-agent.ts";
import { piManagedHostCapabilities, parseHostModelReference } from "./capabilities.ts";
import { adaptPiSession, requirePiSdk } from "./pi-worker.ts";
import { createRootDecisionTool, createTaskResultTool } from "./pi-structured-output.ts";
import { piLoader } from "./sdk-loaders.ts";

const builtInTools = new Set(["read", "bash", "edit", "write", "grep", "find", "ls"]);
const rootToolName = "northstar_stage_decision";
const childToolName = "northstar_task_result";

type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh";

interface PiSession {
  readonly sessionId: string;
  readonly sessionFile?: string;
  readonly isStreaming: boolean;
  subscribe(next: (event: unknown) => void): () => void;
  prompt(prompt: string): Promise<void>;
  abort(): Promise<void>;
  dispose(): void;
}

interface PiSessionManager {
  getSessionId(): string;
  getSessionFile(): string | undefined;
  getLeafId?(): string | null;
  branchWithSummary?(branchFromId: string | null, summary: string, details?: unknown, fromHook?: boolean): string;
}

interface ManagedResourceLoader {
  reload(): Promise<void>;
}

interface PiSdk {
  SessionManager: {
    create(cwd: string): PiSessionManager;
    open(path: string, sessionDir?: string, cwdOverride?: string): PiSessionManager;
    forkFrom(sourcePath: string, targetCwd: string, sessionDir?: string, options?: { parentSession?: string }): PiSessionManager;
  };
  AuthStorage?: { create(): unknown };
  ModelRegistry?: {
    create(authStorage?: unknown): { find(provider: string, modelId: string): unknown };
  };
  SettingsManager?: {
    inMemory(settings?: Record<string, unknown>): unknown;
  };
  DefaultResourceLoader?: new(options: Record<string, unknown>) => unknown;
  createAgentSession(options: Record<string, unknown>): Promise<unknown>;
}

interface RootRecord {
  input: CreateManagedRootInput;
  handle: ManagedHostSessionHandle;
}

interface ChildRecord {
  rootSessionId: string;
  forkIdempotencyKey: string;
  parallelLimit: number;
  activated: boolean;
  task: ManagedTask;
  profile: AgentProfileDefinition;
  handle: ManagedHostChildHandle;
  semaphore: Semaphore;
}

interface ActiveSession {
  session: PiSession;
  settlement?: Promise<unknown>;
}

interface DurableManagedRegistry {
  schemaVersion: "1.0";
  roots: RootRecord[];
  children: Array<Omit<ChildRecord, "semaphore">>;
  abortedRootIds: string[];
}

export class PiManagedAgentAdapter implements ManagedAgentHostAdapter {
  private readonly workingDirectory: string;
  private readonly loader: () => Promise<unknown>;
  private readonly managedProfileDirectory?: string;
  private readonly thinkingLevel: ThinkingLevel;
  private readonly runtimeMaxParallel: number;
  private readonly globalChildSemaphore: Semaphore;
  private readonly roots = new Map<string, RootRecord>();
  private readonly children = new Map<string, ChildRecord>();
  private readonly active = new Map<string, ActiveSession>();
  private readonly pendingRootManagers = new Map<string, PiSessionManager>();
  private readonly abortedRoots = new Set<string>();
  private readonly registryPath: string;
  private registryLoaded?: Promise<void>;
  private registryWrite: Promise<void> = Promise.resolve();

  constructor(options: {
    workingDirectory: string;
    loader?: () => Promise<unknown>;
    managedProfileDirectory?: string;
    thinkingLevel?: ThinkingLevel;
    maxParallel?: number;
  }) {
    this.workingDirectory = options.workingDirectory;
    this.loader = options.loader ?? piLoader;
    this.managedProfileDirectory = options.managedProfileDirectory;
    this.thinkingLevel = options.thinkingLevel ?? "medium";
    this.runtimeMaxParallel = positiveInteger(options.maxParallel ?? Number.MAX_SAFE_INTEGER, "maxParallel");
    this.globalChildSemaphore = new Semaphore(this.runtimeMaxParallel);
    this.registryPath = join(this.workingDirectory, ".northstar", "runtime", "pi-managed-agent-registry.json");
  }

  capabilities(): readonly ManagedHostCapabilityName[] {
    return piManagedHostCapabilities;
  }

  async createRoot(input: CreateManagedRootInput): Promise<ManagedHostSessionHandle> {
    const reserved = await this.prepareRoot(input);
    return await this.activateRoot({ root: reserved, idempotencyKey: input.idempotencyKey });
  }

  async prepareRoot(input: CreateManagedRootInput): Promise<ManagedHostSessionHandle> {
    await this.ensureRegistryLoaded();
    assertNoPiSkillDiscovery(input.loadSkills);
    const replay = [...this.roots.values()].find((record) => record.input.idempotencyKey === input.idempotencyKey);
    if (replay) {
      if (canonicalJson(replay.input) !== canonicalJson(input)) throw new Error("PI_MANAGED_IDEMPOTENCY_CONFLICT: create_root");
      if (this.pendingRootManagers.has(replay.handle.sessionId)) return { ...replay.handle };
      const sdk = await this.loadSdk();
      const inspected = await this.inspectHandle(sdk, replay.handle);
      if (inspected.sessionStatus === "resumable") return inspected;
      this.roots.delete(replay.handle.sessionId);
      this.pendingRootManagers.delete(replay.handle.sessionId);
      await this.persistRegistry();
    }
    const sdk = await this.loadSdk();
    const manager = sdk.SessionManager.create(input.workingDirectory);
    const provisionalHandle = managerSessionHandle(manager);
    this.pendingRootManagers.set(provisionalHandle.sessionId, manager);
    const recordInput = { ...input, tools: [...input.tools], loadSkills: [...input.loadSkills] };
    this.roots.set(provisionalHandle.sessionId, {
      input: recordInput,
      handle: provisionalHandle,
    });
    await this.persistRegistry();
    return provisionalHandle;
  }

  async activateRoot(input: ActivateManagedRootInput): Promise<ManagedHostSessionHandle> {
    await this.ensureRegistryLoaded();
    const root = this.requireRoot(input.root.sessionId);
    if (root.input.idempotencyKey !== input.idempotencyKey) throw new Error("PI_MANAGED_IDEMPOTENCY_CONFLICT: activate_root");
    const sdk = await this.loadSdk();
    const manager = this.pendingRootManagers.get(input.root.sessionId);
    if (!manager) {
      const inspected = await this.inspectHandle(sdk, root.handle);
      if (inspected.sessionStatus === "resumable") return inspected;
      throw new Error(`PI_MANAGED_ROOT_RESERVATION_NOT_ACTIVATABLE: ${input.root.sessionId}`);
    }
    let session: PiSession;
    try {
      session = await this.createSession({
        sdk,
        manager,
        cwd: root.input.workingDirectory,
        model: root.input.model,
        tools: root.input.tools,
        terminalTool: createRootDecisionTool(() => {}),
        terminalToolName: rootToolName,
      });
    } catch (error) {
      throw error;
    }
    const handle = sessionHandle(session, manager);
    if (handle.sessionId !== root.handle.sessionId || handle.sessionFile !== root.handle.sessionFile) {
      session.dispose();
      throw new Error("PI_MANAGED_SESSION_IDENTITY_CHANGED_DURING_CREATE");
    }
    this.roots.set(handle.sessionId, {
      input: root.input,
      handle,
    });
    await this.persistRegistry();
    this.pendingRootManagers.delete(handle.sessionId);
    session.dispose();
    return handle;
  }

  async runRootTurn(input: RunManagedRootTurnInput): Promise<ManagedRootDecisionObservation> {
    await this.ensureRegistryLoaded();
    const root = this.requireRoot(input.root.sessionId);
    this.assertRootActive(input.root.sessionId);
    let decision: RootDecision | undefined;
    const session = await this.takeOrOpenSession({
      handle: input.root,
      cwd: root.input.workingDirectory,
      model: root.input.model,
      tools: root.input.tools,
      terminalTool: createRootDecisionTool((value) => { decision = value; }),
      terminalToolName: rootToolName,
    });
    return await this.runRootTerminalTurn(session, input.root.sessionId, [
      root.input.prompt,
      rootEnvelope(root.input, input.expectedDecisionRound),
      input.prompt,
    ].join("\n\n"), () => decision);
  }

  async forkChildren(input: ForkManagedChildrenInput): Promise<ManagedHostChildHandle[]> {
    await this.ensureRegistryLoaded();
    this.requireRoot(input.root.sessionId);
    this.assertRootActive(input.root.sessionId);
    const replay = this.childrenFor(input.root.sessionId)
      .filter((record) => record.forkIdempotencyKey === input.idempotencyKey);
    const expectedTaskIds = [...input.tasks].map((task) => task.task_id).sort();
    const unexpected = replay.find((record) => !expectedTaskIds.includes(record.task.task_id));
    if (unexpected) throw new Error("PI_MANAGED_IDEMPOTENCY_CONFLICT: fork_children");
    const replayByTaskId = new Map(replay.map((record) => [record.task.task_id, record]));
    const sdk = await this.loadSdk();
    const parallelLimit = Math.min(this.runtimeMaxParallel, positiveInteger(input.maxParallel, "maxParallel"));
    const semaphore = replay[0]?.semaphore ?? new Semaphore(parallelLimit);
    const orderedTasks = [...input.tasks].sort((left, right) => left.task_id.localeCompare(right.task_id));
    const handles: ManagedHostChildHandle[] = [];
    for (const task of orderedTasks) {
      const profile = input.profiles[task.profile];
      if (!profile) throw new Error(`MANAGED_AGENT_PROFILE_UNKNOWN: ${task.profile}`);
      assertNoPiSkillDiscovery(profile.load_skills ?? []);
      const normalizedTask = {
        ...task,
        depends_on: [...task.depends_on],
        read_scope: [...task.read_scope],
        write_scope: [...task.write_scope],
      };
      const normalizedProfile = { ...profile, tools: [...profile.tools], load_skills: [...(profile.load_skills ?? [])] };
      let existing = replayByTaskId.get(task.task_id);
      if (existing && !existing.activated) {
        const inspected = await this.inspectHandle(sdk, existing.handle);
        if (inspected.sessionStatus === "resumable") {
          existing.handle = inspected;
          existing.activated = true;
          await this.persistRegistry();
        } else {
          this.children.delete(existing.handle.sessionId);
          replayByTaskId.delete(task.task_id);
          await this.persistRegistry();
          existing = undefined;
        }
      }
      if (existing) {
        if (existing.parallelLimit !== parallelLimit || canonicalJson(existing.task) !== canonicalJson(normalizedTask) || canonicalJson(existing.profile) !== canonicalJson(normalizedProfile)) {
          throw new Error("PI_MANAGED_IDEMPOTENCY_CONFLICT: fork_children");
        }
        handles.push({ ...existing.handle });
        continue;
      }
      const cwd = task.workspace_path ?? this.workingDirectory;
      const manager = sdk.SessionManager.forkFrom(input.root.sessionFile, cwd, undefined, {
        parentSession: input.root.sessionFile,
      });
      const provisionalHandle: ManagedHostChildHandle = {
        ...managerSessionHandle(manager),
        runId: input.replacementRunIds?.[task.task_id] ?? `run:${task.task_id}:1`,
        taskId: task.task_id,
        parentSessionId: input.root.sessionId,
      };
      const record = {
        rootSessionId: input.root.sessionId,
        forkIdempotencyKey: input.idempotencyKey,
        parallelLimit,
        activated: false,
        task: normalizedTask,
        profile: normalizedProfile,
        handle: provisionalHandle,
        semaphore,
      };
      this.children.set(provisionalHandle.sessionId, record);
      await this.persistRegistry();
      let session: PiSession;
      try {
        session = await this.createSession({
          sdk,
          manager,
          cwd,
          model: profile.model,
          tools: profile.tools,
          terminalTool: createTaskResultTool(() => {}),
          terminalToolName: childToolName,
        });
      } catch (error) {
        this.children.delete(provisionalHandle.sessionId);
        await this.persistRegistry();
        throw error;
      }
      const base = sessionHandle(session, manager);
      if (base.sessionId !== provisionalHandle.sessionId || base.sessionFile !== provisionalHandle.sessionFile) {
        this.children.delete(provisionalHandle.sessionId);
        await this.persistRegistry();
        session.dispose();
        throw new Error("PI_MANAGED_SESSION_IDENTITY_CHANGED_DURING_FORK");
      }
      const handle: ManagedHostChildHandle = { ...provisionalHandle, ...base };
      this.children.set(handle.sessionId, { ...record, handle, activated: true });
      await this.persistRegistry();
      session.dispose();
      handles.push(handle);
    }
    return handles;
  }

  async runChildTurn(input: RunManagedChildTurnInput): Promise<ManagedTaskResultObservation> {
    await this.ensureRegistryLoaded();
    const child = this.requireChild(input.child.sessionId);
    const releaseRoot = await child.semaphore.acquire();
    const releaseGlobal = await this.globalChildSemaphore.acquire();
    try {
      this.assertRootActive(child.rootSessionId);
      let result: TaskResult | undefined;
      const session = await this.takeOrOpenSession({
        handle: input.child,
        cwd: child.task.workspace_path ?? this.workingDirectory,
        model: child.profile.model,
        tools: child.profile.tools,
        terminalTool: createTaskResultTool((value) => { result = value; }),
        terminalToolName: childToolName,
      });
      return await this.runChildTerminalTurn(
        session,
        input.child,
        childPrompt(child, input.prompt),
        child.task.timeout_seconds * 1_000,
        () => result,
      );
    } finally {
      releaseGlobal();
      releaseRoot();
    }
  }

  async resumeSession(input: ResumeManagedSessionInput): Promise<ManagedHostTurnObservation> {
    await this.ensureRegistryLoaded();
    if (input.expectedArtifactKind === "root_decision") {
      const root = this.requireRoot(input.session.sessionId);
      this.assertRootActive(input.session.sessionId);
      let decision: RootDecision | undefined;
      const session = await this.openSession({
        handle: input.session,
        cwd: root.input.workingDirectory,
        model: root.input.model,
        tools: root.input.tools,
        terminalTool: createRootDecisionTool((value) => { decision = value; }),
        terminalToolName: rootToolName,
      });
      return await this.runRootTerminalTurn(session, input.session.sessionId, input.prompt, () => decision);
    }

    if (!("runId" in input.session)) throw new Error("MANAGED_AGENT_CHILD_HANDLE_REQUIRED");
    const child = this.requireChild(input.session.sessionId);
    this.assertRootActive(child.rootSessionId);
    let result: TaskResult | undefined;
    const session = await this.openSession({
      handle: input.session,
      cwd: child.task.workspace_path ?? this.workingDirectory,
      model: child.profile.model,
      tools: child.profile.tools,
      terminalTool: createTaskResultTool((value) => { result = value; }),
      terminalToolName: childToolName,
    });
    return await this.runChildTerminalTurn(
      session,
      input.session,
      childPrompt(child, input.prompt),
      child.task.timeout_seconds * 1_000,
      () => result,
    );
  }

  async compactSession(input: CompactManagedSessionInput): Promise<ManagedHostSessionHandle> {
    await this.ensureRegistryLoaded();
    const rootSessionId = "runId" in input.session ? input.session.parentSessionId : input.session.sessionId;
    const root = this.requireRoot(rootSessionId);
    const sdk = await this.loadSdk();
    const cwd = "runId" in input.session
      ? this.requireChild(input.session.sessionId).task.workspace_path ?? this.workingDirectory
      : root.input.workingDirectory;
    const manager = sdk.SessionManager.open(input.session.sessionFile, undefined, cwd);
    if (!manager.branchWithSummary) throw new Error("PI_MANAGED_CONTEXT_COMPACTION_UNSUPPORTED");
    const leafId = manager.getLeafId?.() ?? null;
    manager.branchWithSummary(leafId, input.summary.slice(0, 8_000), {
      northstar: "managed_session_compaction",
      idempotency_key: input.idempotencyKey,
    });
    return {
      ...input.session,
      sessionStatus: "resumable",
      executionStatus: "idle",
    };
  }

  async inspectTree(input: InspectManagedTreeInput): Promise<ManagedHostTreeObservation> {
    await this.ensureRegistryLoaded();
    const sdk = await this.loadSdk();
    const root = await this.inspectHandle(sdk, input.root);
    const children = await Promise.all(this.childrenFor(input.root.sessionId)
      .map((record) => this.inspectHandle(sdk, record.handle)));
    return { root, children, observedAt: new Date().toISOString() };
  }

  async abortTree(input: AbortManagedTreeInput): Promise<ManagedHostTreeObservation> {
    await this.ensureRegistryLoaded();
    this.requireRoot(input.root.sessionId);
    this.abortedRoots.add(input.root.sessionId);
    await this.persistRegistry();
    const descendants = this.childrenFor(input.root.sessionId)
      .map((record) => this.active.get(record.handle.sessionId))
      .filter((record): record is ActiveSession => record !== undefined);
    await Promise.allSettled(descendants.map((record) => record.session.abort()));
    await Promise.allSettled(descendants.map((record) => record.settlement).filter(Boolean));
    for (const record of descendants) record.session.dispose();

    const root = this.active.get(input.root.sessionId);
    if (root) {
      await Promise.allSettled([root.session.abort()]);
      if (root.settlement) await Promise.allSettled([root.settlement]);
      root.session.dispose();
    }
    for (const record of this.childrenFor(input.root.sessionId)) this.active.delete(record.handle.sessionId);
    this.active.delete(input.root.sessionId);
    return await this.inspectTree(input);
  }

  private async loadSdk(): Promise<PiSdk> {
    const raw = await this.loader();
    requirePiSdk(raw);
    return raw as PiSdk;
  }

  private async ensureRegistryLoaded(): Promise<void> {
    this.registryLoaded ??= this.loadRegistry();
    await this.registryLoaded;
  }

  private async loadRegistry(): Promise<void> {
    let value: DurableManagedRegistry;
    try {
      value = parseDurableRegistry(JSON.parse(await readFile(this.registryPath, "utf8")));
    } catch (error) {
      if (nodeErrorCode(error) === "ENOENT") return;
      throw new Error(`PI_MANAGED_REGISTRY_INVALID: ${error instanceof Error ? error.message : String(error)}`);
    }
    const semaphores = new Map<string, Semaphore>();
    for (const root of value.roots) {
      this.roots.set(root.handle.sessionId, cloneRootRecord(root));
    }
    for (const child of value.children) {
      if (!this.roots.has(child.rootSessionId)) throw new Error(`PI_MANAGED_REGISTRY_INVALID: child root ${child.rootSessionId} is missing`);
      const semaphore = semaphores.get(child.rootSessionId) ?? new Semaphore(Math.min(this.runtimeMaxParallel, child.parallelLimit));
      semaphores.set(child.rootSessionId, semaphore);
      this.children.set(child.handle.sessionId, { ...cloneChildRecord(child), semaphore });
    }
    for (const sessionId of value.abortedRootIds) this.abortedRoots.add(sessionId);
  }

  private async persistRegistry(): Promise<void> {
    this.registryWrite = this.registryWrite.then(async () => {
      const directory = join(this.workingDirectory, ".northstar", "runtime");
      const temporaryPath = `${this.registryPath}.tmp`;
      const registry: DurableManagedRegistry = {
        schemaVersion: "1.0",
        roots: [...this.roots.values()].sort((left, right) => left.handle.sessionId.localeCompare(right.handle.sessionId)).map(cloneRootRecord),
        children: [...this.children.values()].sort((left, right) => left.handle.sessionId.localeCompare(right.handle.sessionId)).map(({ semaphore: _semaphore, ...record }) => cloneChildRecord(record)),
        abortedRootIds: [...this.abortedRoots].sort(),
      };
      await mkdir(directory, { recursive: true });
      await writeFile(temporaryPath, `${JSON.stringify(registry)}\n`, { encoding: "utf8", mode: 0o600 });
      await rename(temporaryPath, this.registryPath);
    });
    await this.registryWrite;
  }

  private async createSession(input: {
    sdk: PiSdk;
    manager: PiSessionManager;
    cwd: string;
    model: string;
    tools: string[];
    terminalTool: unknown;
    terminalToolName: string;
  }): Promise<PiSession> {
    const model = resolveManagedModel(input.sdk, input.model);
    const settingsManager = input.sdk.SettingsManager?.inMemory({ defaultThinkingLevel: this.thinkingLevel });
    const resourceLoader = createManagedResourceLoader(input.sdk, {
      cwd: input.cwd,
      agentDir: this.managedProfileDirectory ?? join(this.workingDirectory, ".northstar", "managed-pi-profile"),
      settingsManager,
    });
    await resourceLoader.reload();
    const result = await input.sdk.createAgentSession({
      cwd: input.cwd,
      sessionManager: input.manager,
      thinkingLevel: this.thinkingLevel,
      tools: allowlistedTools(input.tools, input.terminalToolName),
      customTools: [input.terminalTool],
      ...(this.managedProfileDirectory ? { agentDir: this.managedProfileDirectory } : {}),
      ...(settingsManager ? { settingsManager } : {}),
      resourceLoader,
      ...model,
    });
    return adaptPiSession(result);
  }

  private async takeOrOpenSession(input: Parameters<PiManagedAgentAdapter["openSession"]>[0]): Promise<PiSession> {
    const active = this.active.get(input.handle.sessionId);
    if (active) return active.session;
    return await this.openSession(input);
  }

  private async openSession(input: {
    handle: ManagedHostSessionHandle;
    cwd: string;
    model: string;
    tools: string[];
    terminalTool: unknown;
    terminalToolName: string;
  }): Promise<PiSession> {
    const sdk = await this.loadSdk();
    const manager = sdk.SessionManager.open(input.handle.sessionFile, undefined, input.cwd);
    const session = await this.createSession({ ...input, sdk, manager });
    this.active.set(input.handle.sessionId, { session });
    return session;
  }

  private async runRootTerminalTurn(
    session: PiSession,
    sessionId: string,
    prompt: string,
    artifact: () => RootDecision | undefined,
  ): Promise<ManagedRootDecisionObservation> {
    const turn = await this.runTerminalTurn(session, sessionId, prompt);
    const decision = artifact();
    if (!decision) throw new Error("PI_MANAGED_TERMINAL_OUTPUT_MISSING: northstar_stage_decision");
    return { sessionId, decision, ...turn };
  }

  private async runChildTerminalTurn(
    session: PiSession,
    child: ManagedHostChildHandle,
    prompt: string,
    timeoutMs: number,
    artifact: () => TaskResult | undefined,
  ): Promise<ManagedTaskResultObservation> {
    const turn = await this.runTerminalTurn(session, child.sessionId, prompt, timeoutMs);
    const result = artifact();
    if (!result) throw new Error("PI_MANAGED_TERMINAL_OUTPUT_MISSING: northstar_task_result");
    return { sessionId: child.sessionId, runId: child.runId, result, ...turn };
  }

  private async runTerminalTurn(
    session: PiSession,
    sessionId: string,
    prompt: string,
    timeoutMs?: number,
  ): Promise<{ startedAt: string; endedAt: string; telemetry: ManagedRunTelemetry }> {
    const started = Date.now();
    let errorCount = 0;
    const unsubscribe = session.subscribe((event) => {
      if (eventError(event)) errorCount += 1;
    });
    const promptRun = session.prompt(prompt);
    const active = this.active.get(sessionId) ?? { session };
    active.settlement = promptRun;
    this.active.set(sessionId, active);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let abortRun: Promise<unknown> | undefined;
    try {
      if (timeoutMs === undefined) {
        await promptRun;
      } else {
        await Promise.race([
          promptRun,
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => {
              abortRun = Promise.resolve(session.abort()).catch(() => {});
              reject(new Error(`PI_MANAGED_TURN_TIMEOUT: exceeded ${timeoutMs}ms`));
            }, timeoutMs);
          }),
        ]);
      }
    } finally {
      if (timer) clearTimeout(timer);
      if (abortRun) {
        await abortRun;
        await Promise.allSettled([promptRun]);
      }
      unsubscribe();
      session.dispose();
      this.active.delete(sessionId);
    }
    const ended = Date.now();
    return {
      startedAt: new Date(started).toISOString(),
      endedAt: new Date(ended).toISOString(),
      telemetry: { duration_ms: Math.max(0, ended - started), error_count: errorCount },
    };
  }

  private async inspectHandle<T extends ManagedHostSessionHandle>(sdk: PiSdk, handle: T): Promise<T> {
    let sessionStatus: T["sessionStatus"] = "resumable";
    try {
      const firstLine = (await readFile(handle.sessionFile, "utf8")).split(/\r?\n/, 1)[0]?.trim();
      const header = firstLine ? JSON.parse(firstLine) as { type?: unknown; id?: unknown } : undefined;
      if (header?.type !== "session" || typeof header.id !== "string") {
        throw new Error("Pi session header is invalid");
      }
      sdk.SessionManager.open(handle.sessionFile);
    } catch (error) {
      sessionStatus = nodeErrorCode(error) === "ENOENT" ? "missing" : "corrupt";
    }
    const active = this.active.get(handle.sessionId);
    return {
      ...handle,
      sessionStatus,
      executionStatus: active ? (active.session.isStreaming ? "running" : "idle") : "idle",
    };
  }

  private requireRoot(sessionId: string): RootRecord {
    const root = this.roots.get(sessionId);
    if (!root) throw new Error(`MANAGED_AGENT_ROOT_UNKNOWN: ${sessionId}`);
    return root;
  }

  private requireChild(sessionId: string): ChildRecord {
    const child = this.children.get(sessionId);
    if (!child) throw new Error(`MANAGED_AGENT_CHILD_UNKNOWN: ${sessionId}`);
    return child;
  }

  private assertRootActive(sessionId: string): void {
    if (this.abortedRoots.has(sessionId)) {
      throw new Error(`PI_MANAGED_TREE_ABORTED: ${sessionId}`);
    }
  }

  private childrenFor(rootSessionId: string): ChildRecord[] {
    return [...this.children.values()]
      .filter((record) => record.rootSessionId === rootSessionId)
      .sort((left, right) => left.handle.taskId.localeCompare(right.handle.taskId));
  }
}

function sessionHandle(session: PiSession, manager: PiSessionManager): ManagedHostSessionHandle {
  return {
    host: "pi",
    sessionId: session.sessionId,
    sessionFile: requireSessionFile(session, manager),
    sessionStatus: "resumable",
    executionStatus: session.isStreaming ? "running" : "idle",
  };
}

function managerSessionHandle(manager: PiSessionManager): ManagedHostSessionHandle {
  const sessionId = manager.getSessionId();
  const sessionFile = manager.getSessionFile();
  if (!sessionId || !sessionFile) throw new Error("HOST_SDK_CONFIG_INVALID: Pi managed root intent is not durable");
  return {
    host: "pi",
    sessionId,
    sessionFile,
    sessionStatus: "unknown",
    executionStatus: "idle",
  };
}

function requireSessionFile(session: PiSession, manager: PiSessionManager): string {
  const sessionFile = session.sessionFile ?? manager.getSessionFile();
  if (!sessionFile) throw new Error("HOST_SDK_CONFIG_INVALID: Pi managed session did not provide a persisted session file");
  return sessionFile;
}

function resolveManagedModel(sdk: PiSdk, value: string): Record<string, unknown> {
  const reference = parseHostModelReference(value);
  if (!reference?.provider) throw new Error(`PI_MANAGED_MODEL_NOT_QUALIFIED: ${value}`);
  const authStorage = sdk.AuthStorage?.create();
  const modelRegistry = sdk.ModelRegistry?.create(authStorage);
  const model = modelRegistry?.find(reference.provider, reference.modelId);
  if (!model) throw new Error(`PI_MANAGED_MODEL_NOT_FOUND: ${value}`);
  return { model, ...(authStorage ? { authStorage } : {}), ...(modelRegistry ? { modelRegistry } : {}) };
}

function createManagedResourceLoader(
  sdk: PiSdk,
  input: { cwd: string; agentDir: string; settingsManager?: unknown },
): ManagedResourceLoader {
  if (!sdk.DefaultResourceLoader) {
    throw new Error("HOST_SDK_CONFIG_INVALID: Pi SDK missing DefaultResourceLoader for managed execution");
  }
  return new sdk.DefaultResourceLoader({
    ...input,
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
    systemPrompt: "",
    appendSystemPrompt: [],
    extensionsOverride: (base: Record<string, unknown>) => ({ ...base, extensions: [], errors: [] }),
    skillsOverride: () => ({ skills: [], diagnostics: [] }),
    promptsOverride: () => ({ prompts: [], diagnostics: [] }),
    themesOverride: () => ({ themes: [], diagnostics: [] }),
    agentsFilesOverride: () => ({ agentsFiles: [] }),
    systemPromptOverride: () => undefined,
    appendSystemPromptOverride: () => [],
  });
}

function allowlistedTools(tools: string[], terminalToolName: string): string[] {
  const invalid = tools.filter((tool) => !builtInTools.has(tool));
  if (invalid.length > 0) throw new Error(`PI_MANAGED_TOOL_NOT_ALLOWED: ${invalid.join(",")}`);
  return [...new Set([...tools, terminalToolName])];
}

function assertNoPiSkillDiscovery(skills: string[]): void {
  if (skills.length > 0) throw new Error("PI_MANAGED_PROJECT_DISCOVERY_DISABLED: load_skills must be empty");
}

function rootEnvelope(input: CreateManagedRootInput, decisionRound: number): string {
  return [
    "The terminating northstar_stage_decision call must use:",
    `issue_number=${input.issueNumber}`,
    `stage=${JSON.stringify(input.stage)}`,
    `stage_session_id=${JSON.stringify(input.stageSessionId)}`,
    `decision_round=${decisionRound}`,
    "Use schema_version 1.0, artifact_kind root_decision, a stable decision_id, and the current ISO timestamp as observed_at.",
  ].join("\n");
}

function childPrompt(child: ChildRecord, prompt: string): string {
  return [
    "Northstar assigned this immutable task:",
    JSON.stringify({
      task_id: child.task.task_id,
      title: child.task.title,
      objective: child.task.objective,
      profile: child.task.profile,
      read_scope: child.task.read_scope,
      write_scope: child.task.write_scope,
      workspace_mode: child.task.workspace_mode,
    }),
    "The terminating northstar_task_result call must use:",
    `stage=${JSON.stringify(child.task.stage)}`,
    `stage_session_id=${JSON.stringify(child.task.stage_session_id)}`,
    `task_id=${JSON.stringify(child.task.task_id)}`,
    `run_id=${JSON.stringify(child.handle.runId)}`,
    `profile=${JSON.stringify(child.task.profile)}`,
    "Use schema_version 1.0, artifact_kind task_result, the issue number from root context, and the current ISO timestamp as observed_at.",
    prompt,
  ].join("\n\n");
}

function eventError(event: unknown): boolean {
  const value = event as { type?: unknown; error?: unknown; message?: { stopReason?: unknown; errorMessage?: unknown } };
  return value.type === "error" || value.error !== undefined
    || value.message?.stopReason === "error" || value.message?.errorMessage !== undefined;
}

function nodeErrorCode(error: unknown): unknown {
  return (error as { code?: unknown })?.code;
}

function parseDurableRegistry(value: unknown): DurableManagedRegistry {
  if (!isRecord(value) || value.schemaVersion !== "1.0" || !Array.isArray(value.roots) || !Array.isArray(value.children) || !Array.isArray(value.abortedRootIds)) {
    throw new Error("registry envelope is invalid");
  }
  for (const root of value.roots) {
    if (!isRecord(root) || !isRecord(root.input) || !isSessionHandle(root.handle) || typeof root.input.idempotencyKey !== "string") {
      throw new Error("registry root record is invalid");
    }
  }
  for (const child of value.children) {
    if (
      !isRecord(child) ||
      typeof child.rootSessionId !== "string" ||
      typeof child.forkIdempotencyKey !== "string" ||
      !Number.isSafeInteger(child.parallelLimit) ||
      Number(child.parallelLimit) < 1 ||
      typeof child.activated !== "boolean" ||
      !isRecord(child.task) ||
      !isRecord(child.profile) ||
      !isChildHandle(child.handle)
    ) {
      throw new Error("registry child record is invalid");
    }
  }
  if (!value.abortedRootIds.every((entry) => typeof entry === "string")) throw new Error("registry aborted roots are invalid");
  return {
    schemaVersion: "1.0",
    roots: value.roots.map((root) => cloneRootRecord(root as unknown as RootRecord)),
    children: value.children.map((child) => cloneChildRecord(child as unknown as Omit<ChildRecord, "semaphore">)),
    abortedRootIds: [...value.abortedRootIds] as string[],
  };
}

function cloneRootRecord(record: RootRecord): RootRecord {
  return {
    input: {
      ...record.input,
      tools: [...record.input.tools],
      loadSkills: [...record.input.loadSkills],
    },
    handle: { ...record.handle },
  };
}

function cloneChildRecord(record: Omit<ChildRecord, "semaphore">): Omit<ChildRecord, "semaphore"> {
  return {
    ...record,
    task: {
      ...record.task,
      depends_on: [...record.task.depends_on],
      read_scope: [...record.task.read_scope],
      write_scope: [...record.task.write_scope],
    },
    profile: {
      ...record.profile,
      tools: [...record.profile.tools],
      load_skills: [...(record.profile.load_skills ?? [])],
    },
    handle: { ...record.handle },
  };
}

function isSessionHandle(value: unknown): value is ManagedHostSessionHandle {
  return isRecord(value) && value.host === "pi" && typeof value.sessionId === "string" && typeof value.sessionFile === "string";
}

function isChildHandle(value: unknown): value is ManagedHostChildHandle {
  return isSessionHandle(value) && typeof value.runId === "string" && typeof value.taskId === "string" && typeof value.parentSessionId === "string";
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalValue(value));
}

function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (isRecord(value)) {
    return Object.fromEntries(Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, nested]) => [key, canonicalValue(nested)]));
  }
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function positiveInteger(value: number, field: string): number {
  if (!Number.isSafeInteger(value) || value < 1) throw new Error(`${field} must be a positive safe integer`);
  return value;
}

class Semaphore {
  private available: number;
  private readonly waiters: Array<() => void> = [];

  constructor(limit: number) {
    this.available = positiveInteger(limit, "parallel limit");
  }

  async acquire(): Promise<() => void> {
    if (this.available > 0) {
      this.available -= 1;
    } else {
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.waiters.shift();
      if (next) next();
      else this.available += 1;
    };
  }
}
