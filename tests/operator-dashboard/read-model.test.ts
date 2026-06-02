import test from "node:test";
import assert from "node:assert/strict";
import { buildNorthstarBoard, buildNorthstarIssueDetail } from "../../src/operator-dashboard/read-model.ts";
import type { NorthstarProjectSummary } from "../../src/operator-dashboard/models.ts";
import { newIssueSnapshot } from "../../src/runtime/state-machine.ts";
import type { HistoryEntry } from "../../src/types/control-plane.ts";

const project: NorthstarProjectSummary = {
  projectId: "northstar-test",
  name: "northstar-test",
  root: "/repo",
  repo: "owner/repo",
  hostAdapter: "pi",
  configPath: "/repo/.northstar.yaml",
  runtimeDbPath: "/repo/.northstar/runtime/control-plane.sqlite3",
};

test("board groups issues by lifecycle and preserves host adapter parity", () => {
  const ready = newIssueSnapshot("github:1", {
    lifecycle_state: "ready",
  });
  ready.runtime_context_json.issue_packet = {
    issue_number: "1",
    title: "Ready task",
    source_url: "https://github.com/owner/repo/issues/1",
    labels: ["northstar:ready"],
    dependencies: [],
  };

  const running = newIssueSnapshot("github:2", {
    lifecycle_state: "running",
    stage_cursor: "implementation",
  });
  running.runtime_context_json.child_runs = [{
    child_run_id: "child-2",
    lease_id: "lease-2",
    root_session_id: "root-2",
    role: "developer",
    status: "running",
    session_id: "pi-session-2",
    started_at: "2026-06-02T01:00:00.000Z",
    last_seen_at: "2026-06-02T01:01:00.000Z",
    capability_report: {
      host: "pi",
      applied: ["agent", "model"],
      defaulted: [],
      unsupported: ["mcp_servers"],
    },
  }];

  const board = buildNorthstarBoard({
    project,
    issues: [ready, running],
    historiesByIssueId: new Map(),
    now: "2026-06-02T01:02:00.000Z",
  });

  assert.deepEqual(board.groups.find((group) => group.lifecycle === "ready")?.cards.map((card) => card.issueId), ["github:1"]);
  assert.deepEqual(board.groups.find((group) => group.lifecycle === "running")?.cards.map((card) => card.latestHostAdapter), ["pi"]);
});

test("issue detail includes compact timeline, redacted payload preview, and Pi session link", () => {
  const snapshot = newIssueSnapshot("github:7", { lifecycle_state: "running" });
  snapshot.runtime_context_json.issue_packet = {
    issue_number: "7",
    title: "Inspect task",
    source_url: "https://github.com/owner/repo/issues/7",
    labels: ["northstar:ready"],
    dependencies: [],
  };
  snapshot.runtime_context_json.child_runs = [{
    child_run_id: "child-7",
    lease_id: "lease-7",
    root_session_id: "root-7",
    role: "developer",
    status: "running",
    session_id: "pi-session-7",
    started_at: "2026-06-02T02:00:00.000Z",
    last_seen_at: "2026-06-02T02:01:00.000Z",
    capability_report: {
      host: "pi",
      applied: ["agent"],
      defaulted: ["model"],
      unsupported: [],
    },
  }];
  const history: HistoryEntry[] = [{
    id: 1,
    sequence: 1,
    event_type: "effect_failed_retryable",
    created_at: "2026-06-02T02:01:00.000Z",
    payload: { last_error: "token ghp_abcdefghijklmnopqrstuvwxyz123456 leaked" },
  }];

  const detail = buildNorthstarIssueDetail({
    project,
    snapshot,
    history,
    now: "2026-06-02T02:02:00.000Z",
  });

  assert.equal(detail.title, "Inspect task");
  assert.equal(detail.timeline[0].severity, "error");
  assert.match(JSON.stringify(detail.timeline[0].payloadPreview), /ghp_\*\*\*/);
  assert.equal(detail.sessionLinks[0].host, "pi");
  assert.equal(detail.sessionLinks[0].href, "/?session=pi-session-7");
});
