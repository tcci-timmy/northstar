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

test("watch loop uses the runtime clock when no clock callback is supplied", async () => {
  const heartbeats: string[] = [];
  const loop = createWatchLoop({
    intervalMs: 1,
    maxCycles: 1,
    acquireWriter: async () => ({
      heartbeat: async (now) => {
        if (now) heartbeats.push(now);
      },
      release: async () => undefined,
    }),
    runCycle: async () => ({ activeIssues: 0, effectsStarted: 0 }),
    sleep: async () => undefined,
    shouldStop: () => false,
  });

  assert.deepEqual(await loop.run(), { cycles: 1 });
  assert.equal(heartbeats.length, 2);
  assert.equal(Number.isNaN(Date.parse(heartbeats[0] ?? "")), false);
});

test("watch loop stops when the initial heartbeat fails", async () => {
  let cycles = 0;
  const loop = createWatchLoop({
    intervalMs: 1,
    maxCycles: 1,
    acquireWriter: async () => ({
      heartbeat: async () => {
        throw new Error("initial heartbeat failed");
      },
      release: async () => undefined,
    }),
    runCycle: async () => {
      cycles += 1;
      return { activeIssues: 0, effectsStarted: 0 };
    },
    sleep: async () => undefined,
    shouldStop: () => false,
  });

  assert.deepEqual(await loop.run(), { cycles: 0, skipped_reason: "writer_lock_lost" });
  assert.equal(cycles, 0);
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

test("watch formatter covers structured, lifecycle, color, and compact summary branches", () => {
  assert.equal(compactWatchLogLine({ event: "watch_cycle", value: 1 }), '{"event":"watch_cycle","value":1}');
  for (const secret of [
    "gho_12345678901234567890",
    "github_token",
    "api-key",
    "secret value",
  ]) assert.equal(containsSecretLeak(secret), true);

  const jsonFormatter = createWatchLogFormatter({
    format: "json",
    color: "auto",
    isColorTerminal: false,
    summaryIntervalSeconds: 30,
    now: () => "2026-06-05T06:00:00.000Z",
  });
  assert.deepEqual(jsonFormatter.format({ event: "watch_stopped", cycles: 2 }), ['{"event":"watch_stopped","cycles":2}']);

  const times = [
    "2026-06-05T06:00:00.000Z",
    "2026-06-05T06:00:31.000Z",
  ];
  let tick = 0;
  const formatter = createWatchLogFormatter({
    format: "pretty",
    color: "always",
    isColorTerminal: true,
    summaryIntervalSeconds: 0,
    repo: "owner/repo",
    now: () => times[Math.min(tick++, times.length - 1)],
  });

  for (const event of [
    { event: "project_sync_failed", projection_target: "project", status: "retryable" },
    { event: "runtime_invariant_repair", status: "repaired" },
    { event: "completed", message: "done" },
    { event: "watch_skipped", reason: "writer" },
    { event: "watch_stopped", cycles: 3 },
    { event: "watch_cycle_started", cycle: 1 },
    { event: "watch_cycle_running", cycle: 1, elapsed_ms: 61_000 },
    { event: "custom_event", status: "ok" },
  ]) {
    assert.ok(formatter.format(event).length > 0);
  }

  const cycle = formatter.format({
    event: "watch_cycle",
    active_issues: 7,
    effects_started: 2,
    history_rows: 10,
    issues: [
      null,
      { issue_number: 1, lifecycle_state: "ready", started_at: "2026-06-05T05:00:00.000Z", stage_age: "1h", pr: 2, last_event: "ready", next: "queued" },
      { issueNumber: 2, status: "running", lifecycleState: "running", stage: "implementation", startedAt: "bad", stageStartedAt: "2026-06-05T05:00:00.000Z", hasException: true, worker: "worker", lastEvent: "a very long event name that should be shortened", next: "wait artifact" },
      { issueNumber: 3, lifecycleState: "verifying" },
      { issueNumber: 4, lifecycleState: "verified" },
      { issueNumber: 5, lifecycleState: "release_pending" },
      { issueNumber: 6, lifecycleState: "releasing" },
      { issueNumber: 7, lifecycleState: "failed" },
      { issueNumber: 8, lifecycleState: "cancelled" },
      { issueNumber: 9, lifecycleState: "quarantined" },
      { issueNumber: 10, lifecycleState: "completed" },
    ],
  });
  assert.equal(cycle.some((line) => line.includes("Northstar Watch")), true);
  assert.equal(cycle.some((line) => line.includes("\u001b[")), true);
});

test("watch formatter handles missing metadata and duration boundaries", () => {
  const formatter = createWatchLogFormatter({
    format: "pretty",
    color: "auto",
    isColorTerminal: true,
    summaryIntervalSeconds: 0,
    repo: "owner/repo",
    now: () => "2026-06-05T06:00:00.000Z",
  });

  const lifecycleLines = [
    { event: "completed" },
    { event: "watch_skipped" },
    { event: "watch_stopped" },
    { event: "watch_cycle_started" },
    { event: "watch_cycle_running" },
    { event: "watch_cycle_running", elapsed_ms: 0 },
    { event: "watch_cycle_running", elapsed_ms: -1 },
    { event: "watch_cycle_running", elapsed_ms: 3_661_000 },
    { event: "event_without_status", status: 7 },
  ].flatMap((event) => formatter.format(event));
  assert.equal(lifecycleLines.length, 9);

  const issueId = "stage:42";
  formatter.format({ event: "issue_update", issue_id: issueId, lifecycle_state: "ready", role: "runner", message: "PR #99" });
  formatter.format({ event: "issue_update", issue_id: issueId, role: "", message: "" });
  formatter.format({ event: "issue_update", issue_id: issueId, lifecycle_state: "exception", stage: "verification", role: "runner-2", message: "PR #100" });
  assert.equal(formatter.format({ event: "issue_update", issue_id: "not-an-issue" }).length, 1);

  const table = formatWatchSummaryTable({
    now: "2026-06-05T06:00:00.000Z",
    cycle: {},
    color: true,
    issues: [
      { issueNumber: 1, lifecycleState: "unknown", lastEvent: "none", next: "inspect" },
      { issueNumber: 2, lifecycleState: "ready", lastEvent: "missing", next: "queue" },
      { issueNumber: 3, lifecycleState: "ready", startedAt: "bad", stageStartedAt: "bad", lastEvent: "invalid", next: "retry" },
      { issueNumber: 4, lifecycleState: "ready", startedAt: "2026-06-05T05:59:30.000Z", lastEvent: "seconds", next: "run" },
      { issueNumber: 5, lifecycleState: "ready", startedAt: "2026-06-05T05:58:00.000Z", lastEvent: "minutes", next: "run" },
      { issueNumber: 6, lifecycleState: "ready", startedAt: "2026-06-05T03:30:00.000Z", lastEvent: "hours", next: "run" },
      { issueNumber: 7, lifecycleState: "ready", startedAt: "2026-06-03T03:00:00.000Z", lastEvent: "days-hours", next: "run" },
      { issueNumber: 8, lifecycleState: "ready", startedAt: "2026-06-03T06:00:00.000Z", lastEvent: "days", next: "run" },
      { issueNumber: 9, lifecycleState: "ready", startedAt: "2026-06-05T07:00:00.000Z", lastEvent: "future", next: "run" },
    ],
  });
  assert.equal(table[0]?.includes("Northstar Watch"), true);
  assert.equal(table.some((line) => line.includes("2d3h")), true);

  const issueTable = formatter.format({
    event: "watch_cycle",
    issues: [
      { issue_number: 11, status: "ready", stage_started_at: "2026-06-05T05:00:00.000Z", has_exception: true, last_event: "snake" },
      { issueNumber: 12, lifecycle_state: "running", has_exception: false },
      { issueNumber: "invalid", lifecycleState: "ignored" },
      null,
    ],
  });
  assert.equal(issueTable.some((line) => line.includes("#11")), true);

  const autoFormatter = createWatchLogFormatter({
    format: "pretty",
    color: "auto",
    isColorTerminal: false,
    summaryIntervalSeconds: 30,
  });
  assert.equal(autoFormatter.format({ event: "custom" }).length, 1);
  assert.equal(formatter.format({ event: "watch_cycle" }).length > 0, true);
});
