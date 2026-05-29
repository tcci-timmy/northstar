import test from "node:test";
import assert from "node:assert/strict";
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
