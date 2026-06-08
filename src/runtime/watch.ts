export interface WatchWriterLease {
  assertCurrentOwner?(): Promise<void>;
  heartbeat?(now?: string): Promise<void>;
  release(): Promise<void>;
}

export interface WatchCycleResult {
  activeIssues: number;
  effectsStarted: number;
}

export interface WatchCycleProgressEvent {
  event: "watch_cycle_started" | "watch_cycle_running";
  cycle: number;
  elapsed_ms?: number;
}

export interface WatchLoopOptions {
  intervalMs: number;
  heartbeatIntervalMs?: number;
  maxCycles?: number;
  acquireWriter(): Promise<WatchWriterLease | undefined>;
  runCycle(): Promise<WatchCycleResult>;
  onCycleProgress?(event: WatchCycleProgressEvent): void | Promise<void>;
  sleep(ms: number): Promise<void>;
  shouldStop(): boolean;
  now?: () => string;
}

export interface WatchLoopResult {
  cycles: number;
  skipped_reason?: "writer_lock_unavailable" | "writer_lock_lost";
}

export function createWatchLoop(options: WatchLoopOptions) {
  return {
    async run(): Promise<WatchLoopResult> {
      const writer = await options.acquireWriter();
      if (!writer) {
        return { cycles: 0, skipped_reason: "writer_lock_unavailable" };
      }

      let cycles = 0;
      try {
        while (!options.shouldStop() && (options.maxCycles === undefined || cycles < options.maxCycles)) {
          try {
            await writer.assertCurrentOwner?.();
          } catch {
            return { cycles, skipped_reason: "writer_lock_lost" };
          }
          try {
            await writer.heartbeat?.((options.now ?? (() => new Date().toISOString()))());
          } catch {
            return { cycles, skipped_reason: "writer_lock_lost" };
          }
          const cycleNumber = cycles + 1;
          const cycleStartedAt = Date.now();
          await options.onCycleProgress?.({
            event: "watch_cycle_started",
            cycle: cycleNumber,
            elapsed_ms: 0,
          });
          const cycleHeartbeat = startCycleHeartbeat(writer, { ...options, cycleNumber, cycleStartedAt });
          const cycleRun = options.runCycle();
          const cycleOutcome = await Promise.race([
            cycleRun.then(() => "completed" as const),
            cycleHeartbeat.waitForFailure().then(() => "writer_lock_lost" as const),
          ]);
          if (cycleOutcome === "writer_lock_lost") {
            void cycleRun.catch(() => undefined);
            await cycleHeartbeat.stop();
            return { cycles, skipped_reason: "writer_lock_lost" };
          }
          await cycleRun;
          const heartbeatFailed = await cycleHeartbeat.stop();
          if (heartbeatFailed) {
            return { cycles, skipped_reason: "writer_lock_lost" };
          }
          cycles += 1;
          try {
            await writer.heartbeat?.((options.now ?? (() => new Date().toISOString()))());
          } catch {
            return { cycles, skipped_reason: "writer_lock_lost" };
          }
          if (options.shouldStop() || cycles === options.maxCycles) {
            break;
          }
          await options.sleep(options.intervalMs);
        }
        return { cycles };
      } finally {
        await writer.release();
      }
    },
  };
}

function startCycleHeartbeat(
  writer: WatchWriterLease,
  options: WatchLoopOptions & { cycleNumber?: number; cycleStartedAt?: number },
): { stop(): Promise<boolean>; waitForFailure(): Promise<void> } {
  if (!writer.heartbeat || !options.heartbeatIntervalMs || options.heartbeatIntervalMs <= 0) {
    return {
      stop: async () => false,
      waitForFailure: async () => await new Promise<void>(() => {}),
    };
  }
  let failed = false;
  let notifyFailure: (() => void) | undefined;
  const failureSignal = new Promise<void>((resolve) => {
    notifyFailure = resolve;
  });
  let heartbeatChain = Promise.resolve();
  const heartbeatNow = async () => {
    heartbeatChain = heartbeatChain
      .then(async () => {
        await writer.heartbeat?.((options.now ?? (() => new Date().toISOString()))());
        if (options.cycleNumber !== undefined) {
          await options.onCycleProgress?.({
            event: "watch_cycle_running",
            cycle: options.cycleNumber,
            elapsed_ms: options.cycleStartedAt === undefined ? undefined : Date.now() - options.cycleStartedAt,
          });
        }
      })
      .catch(() => {
        if (!failed) {
          failed = true;
          notifyFailure?.();
        }
      });
    await heartbeatChain;
  };
  const timer = setInterval(() => {
    void heartbeatNow();
  }, options.heartbeatIntervalMs);

  return {
    async stop() {
      clearInterval(timer);
      await heartbeatChain;
      return failed;
    },
    waitForFailure: async () => {
      await failureSignal;
    },
  };
}
