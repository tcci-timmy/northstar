import assert from "node:assert/strict";
import test from "node:test";

import { inspectIssueSnapshot } from "../../src/orchestrator/inspect.ts";

test("inspect issue exposes runtime github project and recovery fields", () => {
  const model = inspectIssueSnapshot({
    issue_id: "issue-88",
    source: "github",
    external_id: "88",
    title: "Inspect",
    body: "body",
    lifecycle_state: "release_pending",
    runtime_context_json: {
      project: { lifecycle: "release_pending", status: "Releasing" },
      pr: { number: 99, url: "https://github.com/owner/repo/pull/99", merge_sha: "" },
      current_stage: "release",
      owner_lease: { lease_id: "lease-1", heartbeat_seq: 3, last_heartbeat_at: "2026-05-31T00:59:00.000Z" },
      child_runs: [{ child_run_id: "child-1", root_session_id: "root-1", status: "running" }],
      cleanup: { backlog: 1 },
    },
    updated_at: "2026-05-31T01:00:00.000Z",
  }, [
    { event_type: "effect_failed_retryable", payload: { reason: "projection failed" } },
  ]);

  assert.equal(model.fields_present >= 12, true);
  assert.equal(model.project_lifecycle, "release_pending");
  assert.equal(model.project_status, "Releasing");
  assert.equal(model.pr_url, "https://github.com/owner/repo/pull/99");
  assert.equal(model.merge_sha, null);
  assert.equal(model.current_stage, "release");
  assert.equal(model.last_heartbeat, "2026-05-31T00:59:00.000Z");
  assert.equal(model.cleanup_backlog, 1);
  assert.match(model.recovery_suggestion, /retryable effect/);
});
