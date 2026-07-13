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

test("inspect separates managed lifecycle, stage session, task, host session, execution, barrier, and projection state", () => {
  const model = inspectIssueSnapshot({
    issue_id: "github:123",
    lifecycle_state: "verifying",
    current_session_id: "pi-verify-root",
    runtime_context_json: {
      stage_cursor: "verification",
      stage_sessions: {
        verification: {
          stage_session_id: "stage:github:123:verification:1",
          stage: "verification",
          role_name: "verification_root",
          root_session_id: "pi-verify-root",
          root_session_file: "/sessions/pi-verify-root.jsonl",
          workflow_id: "software-development",
          workflow_version: "3.0",
          workflow_digest: "workflow-digest",
          root_role_digest: "role-digest",
          status: "waiting_children",
          generation: 1,
          decision_round: 2,
          correction_round: 1,
          verification_round: 2,
          task_ids: ["review"],
          barrier_blockers: ["active_run:review:1"],
          root_session_status: "resumable",
        },
      },
      managed_tasks: {
        review: {
          task_id: "review",
          stage_session_id: "stage:github:123:verification:1",
          stage: "verification",
          title: "Review corrected change",
          objective: "Verify the corrected behavior independently",
          profile: "verifier",
          profile_digest: "profile-digest",
          required: true,
          depends_on: [],
          read_scope: ["src", "tests"],
          write_scope: [],
          workspace_mode: "read_only",
          expected_result: "task_result",
          max_attempts: 2,
          max_correction_rounds: 0,
          timeout_seconds: 120,
          status: "running",
        },
      },
      agent_runs: {
        "run:review:1": {
          run_id: "run:review:1",
          idempotency_key: "managed-run:review:1",
          stage_session_id: "stage:github:123:verification:1",
          task_id: "review",
          profile: "verifier",
          workflow_digest: "workflow-digest",
          profile_digest: "profile-digest",
          parent_run_id: "pi-verify-root",
          session_id: "pi-review-child",
          session_file: "/sessions/pi-review-child.jsonl",
          status: "running",
          attempt: 1,
          correction_round: 0,
          last_observed_at: "2026-07-13T01:01:00.000Z",
          capability_report: {
            host: "pi",
            capabilities: ["durable_session", "structured_decision"],
            observed_at: "2026-07-13T01:00:00.000Z",
          },
          telemetry: {
            duration_ms: 60_000,
            error_count: 0,
            token_usage: { input: 100, output: 40, cache_read: 20, cache_write: 5, total: 165 },
            cost: { estimated_usd: 0.01, known: true },
          },
        },
      },
      managed_correction_feedback: {
        failure_owner: "implementation",
        feedback: "Verification found one bounded assertion mismatch.",
        evidence_refs: ["artifact:verification:42"],
        verification_stage_session_id: "stage:github:123:verification:1",
        verification_round: 2,
      },
      projection_sync: [{
        projection_target: "github_project",
        status: "success",
        attempt: 1,
      }],
    },
  }, [{
    event_type: "managed_child_observed",
    payload: {
      run_id: "run:review:1",
      execution_status: "running",
      prompt: "do not expose this prompt",
      raw_evidence: "do not expose this evidence body",
    },
  }]);

  assert.equal(model.lifecycle_state, "verifying");
  assert.equal(model.managed_lifecycle.current_stage, "verification");
  assert.equal(model.managed_stage?.stage, "verification");
  assert.equal(model.managed_stage?.root_session_status, "resumable");
  assert.equal(model.managed_stage?.resumable, true);
  assert.deepEqual(model.managed_stage?.barrier_blockers, ["active_run:review:1"]);
  assert.equal(model.managed_stage?.correction_round, 1);
  assert.equal(model.managed_tasks[0].acceptance_status, "pending");
  assert.equal(model.managed_host_sessions.find((session) => session.kind === "root")?.session_id, "pi-verify-root");
  assert.equal(model.managed_host_sessions.find((session) => session.kind === "child")?.session_id, "pi-review-child");
  assert.equal(model.managed_executions[0].telemetry.token_usage.total, 165);
  assert.deepEqual(model.managed_barrier?.active_run_ids, ["run:review:1"]);
  assert.equal(model.managed_projections[0].target, "github_project");
  assert.equal(model.managed_feedback?.evidence_refs[0], "artifact:verification:42");
  assert.equal(model.managed_next_action, "reconcile_managed_stage");
  assert.doesNotMatch(JSON.stringify(model), /do not expose this prompt/);
  assert.doesNotMatch(JSON.stringify(model), /do not expose this evidence body/);
});

test("inspect bounds managed task and execution collections", () => {
  const managedTasks = Object.fromEntries(Array.from({ length: 125 }, (_, index) => {
    const taskId = `task-${String(index).padStart(3, "0")}`;
    return [taskId, {
      task_id: taskId,
      stage_session_id: "stage:bounded",
      stage: "implementation",
      title: "bounded",
      objective: "bounded",
      profile: "worker",
      profile_digest: "digest",
      required: true,
      depends_on: [],
      read_scope: [],
      write_scope: [],
      workspace_mode: "isolated",
      expected_result: "task_result",
      max_attempts: 1,
      max_correction_rounds: 0,
      timeout_seconds: 60,
      status: "ready",
    }];
  }));
  const model = inspectIssueSnapshot({
    issue_id: "github:bounded",
    lifecycle_state: "running",
    runtime_context_json: {
      stage_cursor: "implementation",
      stage_sessions: {
        implementation: {
          stage_session_id: "stage:bounded",
          stage: "implementation",
          role_name: "implementation_root",
          root_session_id: "pi-bounded-root",
          root_session_file: "/sessions/pi-bounded-root.jsonl",
          workflow_id: "software-development",
          workflow_version: "3.0",
          workflow_digest: "workflow-digest",
          root_role_digest: "role-digest",
          status: "waiting_children",
          generation: 1,
          decision_round: 1,
          correction_round: 0,
          task_ids: Object.keys(managedTasks),
        },
      },
      managed_tasks: managedTasks,
    },
  }, []);

  assert.equal(model.managed_tasks.length, 100);
  assert.equal(model.managed_stage_sessions.length, 1);
  assert.equal(model.managed_host_sessions.length, 1);
});

test("inspect issue reflects production project fields pr shape release metadata and redacts retryable history", () => {
  const model = inspectIssueSnapshot({
    issue_id: "github:99",
    source: "github",
    external_id: "99",
    title: "Production inspect",
    body: "body",
    lifecycle_state: "completed",
    runtime_context_json: {
      pr: { prNumber: 44, prUrl: "https://github.com/owner/repo/pull/44" },
      release: { merge_sha: "merge-sha-44" },
      current_stage: "release",
      child_runs: [],
    },
    updated_at: "2026-05-31T01:00:00.000Z",
  }, [
    {
      event_type: "effect_failed_retryable",
      payload: {
        reason: "GitHub failed with github_pat_SECRETSECRETSECRETSECRETSECRET",
        token: "github_pat_SECRETSECRETSECRETSECRETSECRET",
      },
    },
  ]);

  assert.equal(model.project_lifecycle, "completed");
  assert.equal(model.project_status, "Done");
  assert.equal(model.pr_url, "https://github.com/owner/repo/pull/44");
  assert.equal(model.merge_sha, "merge-sha-44");
  assert.doesNotMatch(JSON.stringify(model), /github_pat_SECRET/);
  assert.match(JSON.stringify(model.retryable_effects), /\[REDACTED\]/);
});

test("inspect summary does not expose active lease or running child for completed issue", () => {
  const model = inspectIssueSnapshot({
    issue_id: "github:100",
    lifecycle_state: "completed",
    current_session_id: "stale-root",
    runtime_context_json: {
      owner_lease: {
        lease_id: "lease-implementation-github:100",
        root_session_id: "stale-root",
        role: "issue_worker",
        generation: 1,
        heartbeat_seq: 0,
        last_heartbeat_at: "2026-05-31T01:00:00.000Z",
        expires_at: "2026-05-31T01:10:00.000Z",
      },
      stage_cursor: "implementation",
      child_runs: [{
        child_run_id: "stale-root:implement",
        lease_id: "lease-implementation-github:100",
        root_session_id: "stale-root",
        role: "issue_worker",
        status: "running",
        session_id: "stale-root",
        started_at: "2026-05-31T01:00:00.000Z",
        last_seen_at: "2026-05-31T01:00:00.000Z",
      }],
      pr: { prNumber: 100, prUrl: "https://github.com/owner/repo/pull/100" },
      release: { merge_sha: "merge-sha-100" },
    },
  }, []);

  assert.equal(model.owner_lease, null);
  assert.equal(model.current_stage, "completed");
  assert.equal(model.child_runs.some((run) => (run as { status?: string }).status === "running"), false);
});


test("inspect quarantined issue surfaces repair and resume guidance", () => {
  const model = inspectIssueSnapshot({
    issue_id: "github:101",
    lifecycle_state: "quarantined",
    runtime_context_json: {
      blocked_by: ["host_liveness"],
      last_error: "Host root liveness is missing",
    },
  }, []);

  assert.equal(model.next_action, "operator_resume_or_repair_runtime");
  assert.match(model.recovery_suggestion, /northstar repair-runtime/);
  assert.match(model.recovery_suggestion, /northstar resume/);
});
