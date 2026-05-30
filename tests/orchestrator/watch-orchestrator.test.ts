import test from "node:test";
import assert from "node:assert/strict";
import { createWatchOrchestratorRunner, runWatchCycleWithProductionIntake } from "../../src/cli/watch-command.ts";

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

test("watch intakes ready github issues before running cycle", async () => {
  const calls: string[] = [];
  const result = await runWatchCycleWithProductionIntake({
    listReadyIssues: async () => [
      readyIssue({ number: 2, title: "Second" }),
      readyIssue({ number: 1, title: "First" }),
    ],
    orchestrator: {
      intakeIssue: async (input) => {
        calls.push(`intake:${input.issueNumber}`);
      },
      runCycle: async () => ({ activeIssues: 2, effectsStarted: 1, historyRows: 3 }),
    },
    maxStarts: 1,
    autoRelease: false,
  });

  assert.deepEqual(calls, ["intake:1", "intake:2"]);
  assert.equal(result.activeIssues, 2);
  assert.equal(result.historyRows, 3);
});

test("watch skips github ready issue discovery when intake is disabled", async () => {
  let listed = 0;
  const result = await runWatchCycleWithProductionIntake({
    intakeEnabled: false,
    listReadyIssues: async () => {
      listed += 1;
      return [readyIssue({ number: 1, title: "Skipped" })];
    },
    orchestrator: {
      intakeIssue: async () => {
        throw new Error("intake should not run when disabled");
      },
      runCycle: async () => ({ activeIssues: 1, effectsStarted: 0, historyRows: 2 }),
    },
    maxStarts: 1,
    autoRelease: false,
  });

  assert.equal(listed, 0);
  assert.equal(result.activeIssues, 1);
  assert.equal(result.historyRows, 2);
});

function readyIssue(input: { number: number; title: string }) {
  return {
    issueId: `github:${input.number}`,
    number: input.number,
    title: input.title,
    body: `Body ${input.number}`,
    sourceUrl: `https://github.test/issues/${input.number}`,
    labels: ["northstar:ready"],
    dependencies: [],
    dependencyDiscovery: {
      markerDependencies: [],
      nativeLinkedIssueDependencies: [],
      nativeLinkedIssueDependenciesDiscovered: 0,
      duplicatesRemoved: 0,
      nativeLinkedIssueApiFailureRetryable: 0,
      nativeLinkedIssueApiFailureDoesNotFailLifecycle: 1 as const,
    },
  };
}
