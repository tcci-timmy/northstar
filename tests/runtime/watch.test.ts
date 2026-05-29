import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquireFileWatchWriter } from "../../src/runtime/watch-lock.ts";
import { compactWatchLogLine, containsSecretLeak } from "../../src/runtime/watch-logger.ts";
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

test("file watch writer lock rejects a second writer", async () => {
  const dir = await mkdtemp(join(tmpdir(), "northstar-watch-lock-"));
  try {
    const first = await acquireFileWatchWriter(join(dir, "watch.lock"));
    const second = await acquireFileWatchWriter(join(dir, "watch.lock"));

    assert.ok(first);
    assert.equal(second, undefined);
    await first?.release();
    const third = await acquireFileWatchWriter(join(dir, "watch.lock"));
    assert.ok(third);
    await third?.release();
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
