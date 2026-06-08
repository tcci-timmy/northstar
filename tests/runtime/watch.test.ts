import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquireFileWatchWriter } from "../../src/runtime/watch-lock.ts";
import {
  compactWatchLogLine,
  containsSecretLeak,
  createWatchLogFormatter,
  formatWatchSummaryTable,
} from "../../src/runtime/watch-logger.ts";
import { createWatchLoop } from "../../src/runtime/watch.ts";

test("watch loop reconstructs work from store on each cycle", async () => {
  const loaded: string[] = [];
  const loop = createWatchLoop({
    intervalMs: 1,
    maxCycles: 2,
    acquireWriter: async () => ({ release: async () => undefined }),
    runCycle: async () => {
      loaded.push("cycle");
      return { activeIssues: 1, effectsStarted: 0 };
    },
    sleep: async () => undefined,
    shouldStop: () => false,
  });

  const result = await loop.run();

  assert.equal(result.cycles, 2);
  assert.deepEqual(loaded, ["cycle", "cycle"]);
});

test("watch loop stops before starting new effects after shutdown begins", async () => {
  let cycles = 0;
  const loop = createWatchLoop({
    intervalMs: 1,
    maxCycles: 5,
    acquireWriter: async () => ({ release: async () => undefined }),
    runCycle: async () => {
      cycles += 1;
      return { activeIssues: 1, effectsStarted: 1 };
    },
    sleep: async () => undefined,
    shouldStop: () => cycles >= 1,
  });

  const result = await loop.run();

  assert.equal(result.cycles, 1);
});

test("watch loop enforces one writer per project", async () => {
  const loop = createWatchLoop({
    intervalMs: 1,
    maxCycles: 1,
    acquireWriter: async () => undefined,
    runCycle: async () => ({ activeIssues: 0, effectsStarted: 0 }),
    sleep: async () => undefined,
    shouldStop: () => false,
  });

  const result = await loop.run();

  assert.equal(result.cycles, 0);
  assert.equal(result.skipped_reason, "writer_lock_unavailable");
});

test("watch loop heartbeats writer lease before and after each completed cycle", async () => {
  const heartbeats: string[] = [];
  let tick = 0;
  const loop = createWatchLoop({
    intervalMs: 1,
    maxCycles: 2,
    acquireWriter: async () => ({
      heartbeat: async (now) => {
        heartbeats.push(now ?? "missing");
      },
      release: async () => undefined,
    }),
    runCycle: async () => ({ activeIssues: 1, effectsStarted: 0 }),
    sleep: async () => undefined,
    shouldStop: () => false,
    now: () => `2026-05-31T01:00:0${tick++}.000Z`,
  });

  const result = await loop.run();

  assert.equal(result.cycles, 2);
  assert.deepEqual(heartbeats, [
    "2026-05-31T01:00:00.000Z",
    "2026-05-31T01:00:01.000Z",
    "2026-05-31T01:00:02.000Z",
    "2026-05-31T01:00:03.000Z",
  ]);
});

test("watch loop heartbeats writer lease before starting a long cycle", async () => {
  const heartbeats: string[] = [];
  const loop = createWatchLoop({
    intervalMs: 1,
    maxCycles: 1,
    acquireWriter: async () => ({
      heartbeat: async (now) => {
        heartbeats.push(now ?? "missing");
      },
      release: async () => undefined,
    }),
    runCycle: async () => {
      assert.deepEqual(heartbeats, ["2026-05-31T01:30:00.000Z"]);
      return { activeIssues: 1, effectsStarted: 0 };
    },
    sleep: async () => undefined,
    shouldStop: () => false,
    now: () => "2026-05-31T01:30:00.000Z",
  });

  const result = await loop.run();

  assert.equal(result.cycles, 1);
  assert.deepEqual(heartbeats, [
    "2026-05-31T01:30:00.000Z",
    "2026-05-31T01:30:00.000Z",
  ]);
});

test("watch loop keeps heartbeating writer lease while a long cycle is still running", async () => {
  const heartbeats: string[] = [];
  let tick = 0;
  let resolveCycle: (() => void) | undefined;
  const cycleContinues = new Promise<void>((resolve) => {
    resolveCycle = resolve;
  });
  const loop = createWatchLoop({
    intervalMs: 1,
    heartbeatIntervalMs: 1,
    maxCycles: 1,
    acquireWriter: async () => ({
      heartbeat: async (now) => {
        heartbeats.push(now ?? "missing");
        if (heartbeats.length >= 3) {
          resolveCycle?.();
        }
      },
      release: async () => undefined,
    }),
    runCycle: async () => {
      await cycleContinues;
      return { activeIssues: 1, effectsStarted: 0 };
    },
    sleep: async () => undefined,
    shouldStop: () => false,
    now: () => `2026-05-31T01:45:0${tick++}.000Z`,
  });

  const result = await loop.run();

  assert.equal(result.cycles, 1);
  assert.ok(heartbeats.length >= 4, `expected background heartbeats, got ${heartbeats.length}`);
  assert.deepEqual(heartbeats.slice(0, 3), [
    "2026-05-31T01:45:00.000Z",
    "2026-05-31T01:45:01.000Z",
    "2026-05-31T01:45:02.000Z",
  ]);
});

test("watch loop emits visible progress while a long cycle is still running", async () => {
  const progressEvents: string[] = [];
  let resolveCycle: (() => void) | undefined;
  const cycleContinues = new Promise<void>((resolve) => {
    resolveCycle = resolve;
  });
  const loop = createWatchLoop({
    intervalMs: 1,
    heartbeatIntervalMs: 1,
    maxCycles: 1,
    acquireWriter: async () => ({
      heartbeat: async () => {
        if (progressEvents.includes("watch_cycle_running")) {
          resolveCycle?.();
        }
      },
      release: async () => undefined,
    }),
    runCycle: async () => {
      await cycleContinues;
      return { activeIssues: 1, effectsStarted: 0 };
    },
    onCycleProgress: async (event) => {
      progressEvents.push(event.event);
    },
    sleep: async () => undefined,
    shouldStop: () => false,
  });

  const result = await loop.run();

  assert.equal(result.cycles, 1);
  assert.deepEqual(progressEvents.slice(0, 2), ["watch_cycle_started", "watch_cycle_running"]);
});

test("watch loop stops before a cycle when writer ownership is lost", async () => {
  let ownerChecks = 0;
  let cycles = 0;
  const loop = createWatchLoop({
    intervalMs: 1,
    maxCycles: 2,
    acquireWriter: async () => ({
      assertCurrentOwner: async () => {
        ownerChecks += 1;
        if (ownerChecks > 1) {
          throw new Error("stale watch lock owner");
        }
      },
      heartbeat: async () => undefined,
      release: async () => undefined,
    }),
    runCycle: async () => {
      cycles += 1;
      return { activeIssues: 1, effectsStarted: 0 };
    },
    sleep: async () => undefined,
    shouldStop: () => false,
  });

  const result = await loop.run();

  assert.equal(cycles, 1);
  assert.equal(result.cycles, 1);
  assert.equal(result.skipped_reason, "writer_lock_lost");
});

test("watch loop reports ownership loss when heartbeat fails after a completed cycle", async () => {
  let cycles = 0;
  let heartbeats = 0;
  const loop = createWatchLoop({
    intervalMs: 1,
    maxCycles: 2,
    acquireWriter: async () => ({
      assertCurrentOwner: async () => undefined,
      heartbeat: async () => {
        heartbeats += 1;
        if (heartbeats > 1) {
          throw new Error("stale watch lock owner");
        }
      },
      release: async () => undefined,
    }),
    runCycle: async () => {
      cycles += 1;
      return { activeIssues: 1, effectsStarted: 0 };
    },
    sleep: async () => undefined,
    shouldStop: () => false,
  });

  const result = await loop.run();

  assert.equal(cycles, 1);
  assert.equal(result.cycles, 1);
  assert.equal(result.skipped_reason, "writer_lock_lost");
});

test("watch loop stops promptly when writer ownership is lost mid-cycle", async () => {
  let heartbeats = 0;
  let cycleStarted = false;
  const loop = createWatchLoop({
    intervalMs: 1,
    heartbeatIntervalMs: 1,
    maxCycles: 1,
    acquireWriter: async () => ({
      assertCurrentOwner: async () => undefined,
      heartbeat: async () => {
        heartbeats += 1;
        if (heartbeats > 1) {
          throw new Error("stale watch lock owner");
        }
      },
      release: async () => undefined,
    }),
    runCycle: async () => {
      cycleStarted = true;
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 200);
      });
      return { activeIssues: 1, effectsStarted: 0 };
    },
    sleep: async () => undefined,
    shouldStop: () => false,
  });

  const result = await Promise.race([
    loop.run(),
    new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error("watch loop did not stop after writer ownership loss")), 100);
    }),
  ]);

  assert.equal(cycleStarted, true);
  assert.equal(result.cycles, 0);
  assert.equal(result.skipped_reason, "writer_lock_lost");
});

test("file watch writer lock rejects a second writer", async () => {
  const dir = await mkdtemp(join(tmpdir(), "northstar-watch-lock-"));
  try {
    const input = {
      path: join(dir, "watch.lock"),
      projectRoot: dir,
      configPath: join(dir, ".northstar.yaml"),
      staleAfterSeconds: 120,
      now: () => "2026-05-31T01:00:00.000Z",
      isPidAlive: () => true,
    };
    const first = await acquireFileWatchWriter(input);
    const second = await acquireFileWatchWriter(input);

    assert.equal(first.acquired, true);
    assert.equal(second.acquired, false);
    assert.equal(second.reason, "fresh_writer_exists");
    await first.lease?.release();
    const third = await acquireFileWatchWriter(input);
    assert.equal(third.acquired, true);
    await third.lease?.release();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("compact watch logs include cycle metrics and reject secret-shaped values", () => {
  const line = compactWatchLogLine({
    event: "watch_cycle",
    cycle: 1,
    active_issues: 2,
    effects_started: 0,
  });

  assert.match(line, /watch_cycle/);
  assert.match(line, /"cycle":1/);
  assert.equal(containsSecretLeak(line), false);
  assert.equal(containsSecretLeak("Authorization: Bearer abcdefghijklmnop"), true);
});

test("pretty watch logs summarize lifecycle events without heartbeat noise", () => {
  const formatter = createWatchLogFormatter({
    format: "pretty",
    color: "never",
    summaryIntervalSeconds: 30,
    now: () => "2026-06-05T06:00:00.000Z",
  });

  assert.deepEqual(formatter.format({
    event: "owner_heartbeat",
    issue_number: 35,
    lifecycle_state: "running",
  }), []);
  assert.deepEqual(formatter.format({
    event: "project_synced",
    issue_number: 35,
    lifecycle_state: "verifying",
    projection_target: "github_project",
    status: "success",
  }), [
    "06:00:00  #35 verifying  project synced github_project success",
  ]);
});

test("pretty watch logs print an issue summary table on interval cycles", () => {
  let tick = 0;
  const times = [
    "2026-06-05T06:00:00.000Z",
    "2026-06-05T06:00:00.000Z",
    "2026-06-05T06:00:31.000Z",
  ];
  const formatter = createWatchLogFormatter({
    format: "pretty",
    color: "never",
    summaryIntervalSeconds: 30,
    now: () => times[Math.min(tick++, times.length - 1)],
  });

  formatter.format({ event: "project_synced", issue_number: 35, lifecycle_state: "running", status: "success" });
  const firstCycle = formatter.format({ event: "watch_cycle", active_issues: 1, effects_started: 1, history_rows: 5 });
  const secondCycle = formatter.format({ event: "watch_cycle", active_issues: 1, effects_started: 0, history_rows: 1 });

  assert.equal(firstCycle.some((line) => /Issue\s+Status\s+Stage\s+Started\s+Age\s+Stage Age\s+Err\s+PR\s+Last Event\s+Next/.test(line)), true);
  assert.equal(firstCycle.some((line) => /#35\s+running/.test(line)), true);
  assert.equal(firstCycle.some((line) => /wait artifact/.test(line)), true);
  assert.equal(secondCycle.some((line) => /Northstar Watch/.test(line)), true);
});

test("summary table aligns management fields and highlights next actions", () => {
  const table = formatWatchSummaryTable({
    now: "2026-06-05T06:30:00.000Z",
    repo: "todo-web",
    cycle: { activeIssues: 2, effectsStarted: 0, historyRows: 8 },
    issues: [
      {
        issueNumber: 35,
        status: "verifying",
        lifecycleState: "verifying",
        stage: "verification",
        startedAt: "2026-06-05T06:00:00.000Z",
        age: "30m",
        stageAge: "6m",
        hasException: false,
        worker: "verifier_agent",
        pr: 37,
        lastEvent: "tests pass",
        next: "wait verifier",
      },
      {
        issueNumber: 36,
        status: "exception",
        lifecycleState: "exception",
        stage: "verification",
        startedAt: "2026-06-05T06:10:00.000Z",
        age: "20m",
        stageAge: "2m",
        hasException: true,
        worker: "verifier_agent",
        pr: 38,
        lastEvent: "browser failed",
        next: "reconcile",
      },
    ],
    color: false,
  });

  assert.match(table.join("\n"), /Northstar Watch\s+06:30:00\s+repo=todo-web\s+active=2\s+started=0\s+history=8\s+ready=0\s+running=0\s+verifying=1\s+releasing=0\s+exception=1/);
  assert.match(table.join("\n"), /#35\s+verifying\s+verification\s+06:00:00\s+30m\s+6m\s+-\s+#37\s+tests pass\s+wait verifier/);
  assert.match(table.join("\n"), /#36\s+exception\s+verification\s+06:10:00\s+20m\s+2m\s+yes\s+#38\s+browser failed\s+reconcile/);
});
