import test from "node:test";
import assert from "node:assert/strict";
import { resolveExceptionPolicy } from "../../src/runtime/exception-policy.ts";
import { newIssueSnapshot } from "../../src/runtime/state-machine.ts";
import type { WorkflowDefinition } from "../../src/types/workflow.ts";

const workflow: WorkflowDefinition = {
  id: "issue_to_pr_release",
  version: "2.0",
  domain: "software_development",
  roles: {
    implementation_agent: {
      run_mode: "background_child",
      agent: "build",
      load_skills: [],
      artifact: "implementation_result",
      timeout_seconds: 30,
    },
    verifier_agent: {
      run_mode: "background_child",
      agent: "review",
      load_skills: [],
      artifact: "verification_result",
      timeout_seconds: 30,
    },
    release_agent: {
      run_mode: "background_child",
      agent: "release",
      load_skills: [],
      artifact: "release_result",
      timeout_seconds: 30,
    },
  },
  stages: {
    implementation: {
      lifecycle_state: "running",
      role: "implementation_agent",
      on_success: "verification",
    },
    verification: {
      lifecycle_state: "verifying",
      role: "verifier_agent",
      on_success: "verified",
    },
    release: {
      lifecycle_state: "release_pending",
      role: "release_agent",
      on_success: "completed",
    },
  },
  exception_policy: {
    rules: [
      {
        name: "verification_retryable_returns_to_implementation",
        match: {
          source_stage: "verification",
          artifact_kind: "verification_result",
          status: "failed_retryable",
        },
        action: {
          type: "return_to_stage",
          target_stage: "implementation",
          carry_forward: ["feedback_for_implementation"],
        },
        on_exhausted: { type: "quarantine" },
      },
      {
        name: "release_retryable_retries_release",
        match: {
          source_stage: "release",
          artifact_kind: "release_result",
          status: "failed_retryable",
        },
        action: {
          type: "retry_stage",
          target_stage: "release",
        },
        on_exhausted: { type: "quarantine" },
      },
      {
        name: "blocked_requires_operator",
        match: {
          status: "blocked",
        },
        action: {
          type: "quarantine",
        },
      },
    ],
    default: {
      action: {
        type: "quarantine",
      },
    },
  },
};

test("exception resolver returns verification retryable failures to implementation", () => {
  const snapshot = newIssueSnapshot("github:7", {
    lifecycle_state: "exception",
    runtime_context_json: {
      exception: {
        id: "exc-1",
        source_stage: "verification",
        source_lifecycle: "verifying",
        source_role: "verifier_agent",
        artifact_kind: "verification_result",
        status: "failed_retryable",
        category: "agent_reported_failure",
        severity: "retryable",
        retryable: true,
        attempt_count: 1,
        payload: { feedback_for_implementation: ["fix filter behavior"] },
      },
    },
  });

  const result = resolveExceptionPolicy(snapshot, workflow, {
    maxRecoveryAttempts: 2,
    now: "2026-06-03T00:00:00.000Z",
  });

  assert.equal(result.snapshot.lifecycle_state, "running");
  assert.equal(result.snapshot.runtime_context_json.stage_cursor, "implementation");
  assert.deepEqual(result.snapshot.runtime_context_json.exception_carry_forward, {
    feedback_for_implementation: ["fix filter behavior"],
  });
  assert.equal(result.history.at(-1)?.event_type, "exception_resolved");
});

test("exception resolver exhausts retry budget to quarantined", () => {
  const snapshot = newIssueSnapshot("github:8", {
    lifecycle_state: "exception",
    runtime_context_json: {
      exception: {
        id: "exc-2",
        source_stage: "release",
        source_lifecycle: "release_pending",
        source_role: "release_agent",
        artifact_kind: "release_result",
        status: "failed_retryable",
        category: "agent_reported_failure",
        severity: "retryable",
        retryable: true,
        attempt_count: 2,
      },
    },
  });

  const result = resolveExceptionPolicy(snapshot, workflow, {
    maxRecoveryAttempts: 2,
    now: "2026-06-03T00:00:00.000Z",
  });

  assert.equal(result.snapshot.lifecycle_state, "quarantined");
  assert.equal(result.history.at(-1)?.event_type, "exception_resolved");
  assert.equal(result.history.at(-1)?.payload.exhausted, true);
});
