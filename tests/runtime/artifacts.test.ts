import test from "node:test";
import assert from "node:assert/strict";
import {
  validateArtifactPayload,
  ArtifactValidationError,
  artifactRejectionHistory,
} from "../../src/runtime/artifacts.ts";

const common = {
  schema_version: "1.0",
  issue_number: 35,
  role: "issue_worker",
  status: "success",
  observed_at: "2026-05-29T04:00:00.000Z",
  summary: "done",
  retryable: false,
};

test("worker_result success requires branch metadata and compact changed files", () => {
  const artifact = validateArtifactPayload({
    ...common,
    artifact_kind: "worker_result",
    branch: "northstar/issue-35",
    base_branch: "main",
    commit_sha: "abc123",
    changed_files: ["src/runtime/artifacts.ts"],
    self_check_summary: "npm test passed",
  });

  assert.equal(artifact.artifact_kind, "worker_result");
  assert.equal(artifact.status, "success");
});

test("evidence_packet pass requires PR gate metadata", () => {
  const artifact = validateArtifactPayload({
    ...common,
    artifact_kind: "evidence_packet",
    role: "pr_verifier",
    status: "pass",
    pr_number: 42,
    base_branch: "main",
    gate_results: [{ name: "npm test", status: "pass" }],
    verifier: { session_id: "verifier-1" },
  });

  assert.equal(artifact.artifact_kind, "evidence_packet");
});

test("release_result success requires merge confirmation fields", () => {
  const artifact = validateArtifactPayload({
    ...common,
    artifact_kind: "release_result",
    role: "release_worker",
    pr_number: 42,
    merge_status: "merged",
    merged_sha: "def456",
    local_sync_result: { status: "success" },
    cleanup_result: { status: "success" },
  });

  assert.equal(artifact.artifact_kind, "release_result");
});

test("artifact validators reject invalid payloads with stable codes", () => {
  const invalidCases = [
    [{ ...common, artifact_kind: "worker_result" }, "ARTIFACT_MISSING_FIELD"],
    [{ ...common, artifact_kind: "evidence_packet", status: "pass" }, "ARTIFACT_MISSING_FIELD"],
    [{ ...common, artifact_kind: "release_result", merge_status: "merged" }, "ARTIFACT_MISSING_FIELD"],
    [{ ...common, artifact_kind: "unknown" }, "ARTIFACT_UNKNOWN_KIND"],
    [{ ...common, artifact_kind: "worker_result", status: "success", branch: "b", base_branch: "main", commit_sha: "c", changed_files: "src/a.ts", self_check_summary: "ok" }, "ARTIFACT_FIELD_TYPE"],
    [{ ...common, artifact_kind: "worker_result", status: "success", branch: "b", base_branch: "main", commit_sha: "c", changed_files: ["src/a.ts"], self_check_summary: "ok", raw_transcript: "secret" }, "ARTIFACT_RAW_LOG_REJECTED"],
    [{ ...common, artifact_kind: "worker_result", status: "blocked", retryable: false }, "ARTIFACT_RETRYABLE_MISMATCH"],
    [{ ...common, artifact_kind: "release_result", status: "success", pr_number: 42, merge_status: "open", merged_sha: "sha" }, "ARTIFACT_MERGE_NOT_CONFIRMED"],
    [{ ...common, artifact_kind: "worker_result", summary: "x".repeat(5001) }, "ARTIFACT_FIELD_TOO_LARGE"],
    [{ ...common, artifact_kind: "worker_result", issue_number: "35" }, "ARTIFACT_FIELD_TYPE"],
    [{ ...common, artifact_kind: "worker_result", observed_at: "not-a-date" }, "ARTIFACT_FIELD_TYPE"],
    [{ ...common, artifact_kind: "worker_result", retryable: "no" }, "ARTIFACT_FIELD_TYPE"],
  ] as const;

  assert.equal(invalidCases.length, 12);
  for (const [payload, code] of invalidCases) {
    assert.throws(
      () => validateArtifactPayload(payload),
      (error) => {
        assert.ok(error instanceof ArtifactValidationError);
        assert.equal(error.code, code);
        return true;
      },
    );
  }
});

test("artifact rejection history is compact and auditable", () => {
  const history = artifactRejectionHistory("issue-35", {
    artifact_kind: "worker_result",
    role: "issue_worker",
    reason: "ARTIFACT_MISSING_FIELD",
    path: "branch",
  });

  assert.equal(history.event_type, "artifact_rejected");
  assert.equal(history.payload.reason, "ARTIFACT_MISSING_FIELD");
  assert.equal(history.payload.artifact_kind, "worker_result");
});
