export interface WatchWriterLease {
  assertCurrentOwner?(): Promise<void>;
  heartbeat?(now?: string): Promise<void>;
  release(): Promise<void>;
}

export interface WatchCycleResult {
  activeIssues: number;
  effectsStarted: number;
}

export interface WatchLoopOptions {
  intervalMs: number;
  heartbeatIntervalMs?: number;
  maxCycles?: number;
  acquireWriter(): Promise<WatchWriterLease | undefined>;
  runCycle(): Promise<WatchCycleResult>;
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
          const cycleHeartbeat = startCycleHeartbeat(writer, options);
          await options.runCycle();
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

function startCycleHeartbeat(writer: WatchWriterLease, options: WatchLoopOptions): { stop(): Promise<boolean> } {
  if (!writer.heartbeat || !options.heartbeatIntervalMs || options.heartbeatIntervalMs <= 0) {
    return { stop: async () => false };
  }
  let failed = false;
  let heartbeatChain = Promise.resolve();
  const heartbeatNow = async () => {
    heartbeatChain = heartbeatChain
      .then(async () => {
        await writer.heartbeat?.((options.now ?? (() => new Date().toISOString()))());
      })
      .catch(() => {
        failed = true;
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
  };
}
