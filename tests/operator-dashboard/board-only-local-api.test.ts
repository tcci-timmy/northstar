import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNorthstarBoardOnlyLocalApi } from "../../src/operator-dashboard/board-only-local-api.ts";
import { newIssueSnapshot } from "../../src/runtime/state-machine.ts";
import { SqliteControlPlaneStore } from "../../src/runtime/store.ts";

test("board-only local API reads board, issue detail, and history events", async () => {
  const fixture = await createBoardOnlyFixture();
  try {
    const api = createNorthstarBoardOnlyLocalApi({
      configPath: fixture.configPath,
      now: () => "2026-06-07T00:00:00.000Z",
    });

    const project = api.getProject();
    const board = api.getBoard();
    const detail = api.getIssue("github:21");
    const events = api.listIssueEvents("github:21");

    assert.equal(project.repo, "owner/repo");
    assert.equal(project.id, "northstar-board-only");
    assert.equal(board.groups.find((group) => group.lifecycle === "ready")?.cards.length, 1);
    assert.equal(detail.title, "Board-only issue");
    assert.equal(events[0].eventType, "runtime_event");
  } finally {
    await fixture.cleanup();
  }
});

async function createBoardOnlyFixture() {
  const root = await mkdtemp(join(tmpdir(), "northstar-board-only-"));
  const configPath = join(root, ".northstar.yaml");
  const dbPath = join(root, ".northstar", "runtime", "control-plane.sqlite3");

  await mkdir(join(root, ".northstar", "runtime"), { recursive: true });
  await writeFile(configPath, configContent(root));

  const store = SqliteControlPlaneStore.open(dbPath);
  try {
    const snapshot = newIssueSnapshot("github:21", { lifecycle_state: "ready" });
    snapshot.runtime_context_json.issue_packet = {
      issue_number: "21",
      title: "Board-only issue",
      source_url: "https://github.com/owner/repo/issues/21",
      labels: ["northstar:ready"],
      dependencies: [],
    };
    store.createIssue(snapshot);
    store.recordIdempotentHistory("github:21", {
      event_type: "runtime_event",
      created_at: "2026-06-07T00:00:00.000Z",
      payload: {
        idempotency_key: "runtime-event-21",
        summary: "Issue is visible to board-only API",
      },
    });
  } finally {
    store.close();
  }

  return {
    configPath,
    cleanup: () => rm(root, { recursive: true, force: true }),
  };
}

function configContent(root: string): string {
  return `schema_version: "1.1"

project:
  name: northstar-board-only
  root: "${root}"

runtime:
  db_path: .northstar/runtime/control-plane.sqlite3
  host_adapter: pi
  development_capacity: 1
  release_capacity: 1
  heartbeat_interval_seconds: 30
  lease_timeout_seconds: 180
  child_timeout_seconds: 1800
  watch_lock_stale_seconds: 120
  max_recovery_attempts: 2
  auto_release: false
  session_scope: stage_root

workflow:
  package: northstar/workflows/issue-to-pr-release
  id: issue_to_pr_release
  version: "1.0"
  domain: software_development

github:
  repo: owner/repo
  intake:
    enabled: true
    label: northstar:ready
  sync:
    enabled: false
    retry_backoff_seconds:
      - 30
      - 120

git:
  base_branch: main
  worktrees_dir: .northstar/runtime/worktrees
  sync_worktree_dir: .northstar/runtime/sync-worktrees/main

cleanup:
  completed_worktrees: archive
  keep_last: 5
  failed_or_quarantined: keep

policy:
  github_sync_blocks_lifecycle: false
  quarantine_requires_operator: true
`;
}
