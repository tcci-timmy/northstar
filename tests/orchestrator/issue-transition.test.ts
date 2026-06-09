import test from "node:test";
import assert from "node:assert/strict";

import { assertNoOperatorMessages, commitIssueTransition } from "../../src/orchestrator/issue-transition.ts";
import { newIssueSnapshot } from "../../src/runtime/state-machine.ts";

test("commitIssueTransition writes history and snapshot in one store call", () => {
  const calls: Array<{ issueId: string; historyLength: number; lifecycle: string }> = [];
  const snapshot = newIssueSnapshot("github:7", { lifecycle_state: "running" });
  const store = {
    appendHistoryBatchAndUpdateSnapshot(issueId: string, history: Array<{ event_type: string }>, next: { lifecycle_state: string }) {
      calls.push({ issueId, historyLength: history.length, lifecycle: next.lifecycle_state });
    },
  } as unknown as {
    appendHistoryBatchAndUpdateSnapshot(issueId: string, history: Array<{ event_type: string }>, next: { lifecycle_state: string }): void;
  };

  const committed = commitIssueTransition({
    store: store as never,
    issueId: "github:7",
    transition: {
      snapshot,
      history: [{ event_type: "child_run_started", payload: {} }],
      operatorMessages: [],
    },
  });

  assert.equal(committed.lifecycle_state, "running");
  assert.deepEqual(calls, [{ issueId: "github:7", historyLength: 1, lifecycle: "running" }]);
});

test("assertNoOperatorMessages surfaces transition guard failures", () => {
  assert.throws(
    () => assertNoOperatorMessages({
      operatorMessages: [{ code: "duplicate_owner_lease", message: "already owned" }],
    }, "github:9"),
    /github:9 transition blocked by operator guard: duplicate_owner_lease: already owned/,
  );
});

test("commitIssueTransition can enforce operator-message guard", () => {
  const store = {
    appendHistoryBatchAndUpdateSnapshot() {
      throw new Error("store must not be called when guard blocks transition");
    },
  } as unknown as {
    appendHistoryBatchAndUpdateSnapshot(): void;
  };

  assert.throws(
    () => commitIssueTransition({
      store: store as never,
      issueId: "github:10",
      requireNoOperatorMessages: true,
      transition: {
        snapshot: newIssueSnapshot("github:10"),
        history: [],
        operatorMessages: [{ code: "unknown_stage", message: "Unknown stage" }],
      },
    }),
    /github:10 transition blocked by operator guard: unknown_stage: Unknown stage/,
  );
});
