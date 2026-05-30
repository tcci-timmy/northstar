import test from "node:test";
import assert from "node:assert/strict";
import { createWatchOrchestratorRunner } from "../../src/cli/watch-command.ts";

test("watch delegates business flow to orchestrator runner", async () => {
  const calls: string[] = [];
  const runner = createWatchOrchestratorRunner({
    runCycle: async () => {
      calls.push("orchestrator.runCycle");
      return {
        activeIssues: 2,
        effectsStarted: 1,
        summary: {
          watch_cycles_completed: 1,
          watch_intake_processed: 1,
          watch_issues_started: 1,
          watch_secret_leaks: 0,
        },
      };
    },
  });

  const result = await runner();
  assert.equal(result.activeIssues, 2);
  assert.equal(result.effectsStarted, 1);
  assert.deepEqual(calls, ["orchestrator.runCycle"]);
});
