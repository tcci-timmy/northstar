import type { HistoryEntry } from "../types/control-plane.ts";
import type { WorkflowDefinition } from "../types/workflow.ts";
import { redactSecrets } from "./redaction.ts";

export type ArtifactKind =
  | "worker_result"
  | "evidence_packet"
  | "implementation_result"
  | "verification_result"
  | "release_result"
  | "root_decision"
  | "task_result";
export type ArtifactStatus =
  | "success"
  | "pass"
  | "completed"
  | "ready_for_verification"
  | "blocked"
  | "failed_retryable"
  | "failed_terminal";

export type ArtifactValidationErrorCode =
  | "ARTIFACT_BINDING_MISMATCH"
  | "ARTIFACT_UNKNOWN_KIND"
  | "ARTIFACT_MISSING_FIELD"
  | "ARTIFACT_FIELD_TYPE"
  | "ARTIFACT_FIELD_TOO_LARGE"
  | "ARTIFACT_RAW_LOG_REJECTED"
  | "ARTIFACT_SECRET_VALUE"
  | "ARTIFACT_BROWSER_EVIDENCE_REQUIRED"
  | "ARTIFACT_RETRYABLE_MISMATCH"
  | "ARTIFACT_MERGE_NOT_CONFIRMED";

export class ArtifactValidationError extends Error {
  readonly code: ArtifactValidationErrorCode;
  readonly path: string;

  constructor(code: ArtifactValidationErrorCode, path: string, message: string) {
    super(`${code} at ${path}: ${message}`);
    this.name = "ArtifactValidationError";
    this.code = code;
    this.path = path;
  }
}

export interface NormalizedArtifact {
  schema_version: string;
  artifact_kind: ArtifactKind;
  issue_number: number;
  role: string;
  status: ArtifactStatus;
  observed_at: string;
  summary: string;
  retryable: boolean;
  payload: Record<string, unknown>;
}

const rawLogFields = new Set([
  "log", "raw_log", "raw_transcript", "transcript", "raw_browser_trace", "terminal_log", "full_log",
  "raw_yaml", "raw_yml", "yaml", "yml", "raw_profile", "raw_profile_yaml", "profile_yaml", "workflow_yaml",
  "prompt", "prompt_template", "raw_prompt", "system_prompt", "user_prompt",
]);
const allowedKinds = new Set([
  "worker_result",
  "evidence_packet",
  "implementation_result",
  "verification_result",
  "release_result",
  "root_decision",
  "task_result",
]);
const allowedStatuses = new Set([
  "success",
  "pass",
  "completed",
  "ready_for_verification",
  "blocked",
  "failed_retryable",
  "failed_terminal",
]);

export function validateArtifactPayload(value: unknown, workflow?: WorkflowDefinition): NormalizedArtifact {
  const record = objectValue(value, "artifact");
  rejectRawFields(record, "artifact");
  rejectSecretValues(record, "artifact");

  const artifact_kind = stringValue(record.artifact_kind, "artifact_kind") as ArtifactKind;
  const customSchema = workflow?.artifact_schemas?.[artifact_kind];
  if (!allowedKinds.has(artifact_kind) && !customSchema) {
    throw new ArtifactValidationError("ARTIFACT_UNKNOWN_KIND", "artifact_kind", `unknown artifact kind ${artifact_kind}`);
  }

  if (artifact_kind === "root_decision") {
    return validateManagedRootDecision(record);
  }
  if (artifact_kind === "task_result") {
    return validateManagedTaskResult(record);
  }

  const status = stringValue(record.status, "status") as ArtifactStatus;
  if (!allowedStatuses.has(status)) {
    throw new ArtifactValidationError("ARTIFACT_FIELD_TYPE", "status", `unknown artifact status ${status}`);
  }

  const normalized: NormalizedArtifact = {
    schema_version: stringValue(record.schema_version, "schema_version"),
    artifact_kind,
    issue_number: numberValue(record.issue_number, "issue_number"),
    role: stringValue(record.role, "role"),
    status,
    observed_at: isoDateValue(record.observed_at, "observed_at"),
    summary: compactStringValue(record.summary, "summary", 5000),
    retryable: booleanValue(record.retryable, "retryable"),
    payload: record,
  };

  if (normalized.status === "completed" && artifact_kind !== "release_result") {
    throw new ArtifactValidationError("ARTIFACT_FIELD_TYPE", "status", `${artifact_kind} does not support status completed`);
  }

  if (normalized.status === "ready_for_verification" && artifact_kind !== "implementation_result") {
    throw new ArtifactValidationError("ARTIFACT_FIELD_TYPE", "status", `${artifact_kind} does not support status ready_for_verification`);
  }

  if ((normalized.status === "blocked" || normalized.status === "failed_retryable") && !normalized.retryable) {
    throw new ArtifactValidationError("ARTIFACT_RETRYABLE_MISMATCH", "retryable", `${normalized.status} artifacts must be retryable`);
  }

  if (artifact_kind === "worker_result" && normalized.status === "success") {
    requireString(record.branch, "branch");
    requireString(record.base_branch, "base_branch");
    requireString(record.commit_sha, "commit_sha");
    requireStringArray(record.changed_files, "changed_files");
    requireArray(record.commands_run, "commands_run");
    objectValue(record.test_summary, "test_summary");
    requireString(record.self_check_summary, "self_check_summary");
  }

  if (artifact_kind === "evidence_packet" && normalized.status === "pass") {
    numberValue(record.pr_number, "pr_number");
    requireString(record.base_branch, "base_branch");
    requireArray(record.gate_results, "gate_results");
    objectValue(record.verifier, "verifier");
    if (record.browser_required !== undefined && typeof record.browser_required !== "boolean") {
      throw new ArtifactValidationError("ARTIFACT_FIELD_TYPE", "browser_required", "browser_required must be a boolean");
    }
    if (record.browser_required === true) {
      if (record.browser_evidence === undefined) {
        throw new ArtifactValidationError("ARTIFACT_BROWSER_EVIDENCE_REQUIRED", "browser_evidence", "browser evidence is required");
      }
      const browserEvidence = objectValue(record.browser_evidence, "browser_evidence");
      if (booleanValue(browserEvidence.ran, "browser_evidence.ran") !== true) {
        throw new ArtifactValidationError("ARTIFACT_BROWSER_EVIDENCE_REQUIRED", "browser_evidence.ran", "browser evidence must have run");
      }
      const testsPassed = numberValue(browserEvidence.tests_passed, "browser_evidence.tests_passed");
      if (testsPassed <= 0) {
        throw new ArtifactValidationError("ARTIFACT_BROWSER_EVIDENCE_REQUIRED", "browser_evidence.tests_passed", "browser evidence must include passing tests");
      }
    }
  }

  if (artifact_kind === "implementation_result" && normalized.status === "ready_for_verification") {
    const pr = objectValue(record.pr, "pr");
    requireString(pr.url, "pr.url");
    numberValue(pr.number, "pr.number");
    requireStringArray(record.changed_files, "changed_files");
    requireArray(record.commands_run, "commands_run");
    requireString(record.self_check_summary, "self_check_summary");
    requireArray(record.evidence, "evidence");
    requireMatchingWorkspaceEvidence(record.workspace_evidence, "workspace_evidence");
    const workspaceEvidence = objectValue(record.workspace_evidence, "workspace_evidence");
    requireString(workspaceEvidence.base_source, "workspace_evidence.base_source");
    requireString(workspaceEvidence.base_commit, "workspace_evidence.base_commit");
  }

  if (artifact_kind === "verification_result" && normalized.status === "pass") {
    const review = objectValue(record.review, "review");
    if (typeof review.requirements_passed !== "boolean") {
      throw new ArtifactValidationError("ARTIFACT_FIELD_TYPE", "review.requirements_passed", "review.requirements_passed must be a boolean");
    }
    if (typeof review.code_review_passed !== "boolean") {
      throw new ArtifactValidationError("ARTIFACT_FIELD_TYPE", "review.code_review_passed", "review.code_review_passed must be a boolean");
    }

    const functionalReview = objectValue(record.functional_review, "functional_review");
    if (functionalReview.required === true && functionalReview.status !== "pass") {
      throw new ArtifactValidationError(
        "ARTIFACT_FIELD_TYPE",
        "functional_review.status",
        "required functional review must have status=pass",
      );
    }

    const browserEvidence = objectValue(record.browser_evidence, "browser_evidence");
    if (browserEvidence.required === true && booleanValue(browserEvidence.ran, "browser_evidence.ran") !== true) {
      throw new ArtifactValidationError(
        "ARTIFACT_BROWSER_EVIDENCE_REQUIRED",
        "browser_evidence.ran",
        "required browser evidence must run",
      );
    }
    requireBrowserScreenshotsWhenRan(browserEvidence, "browser_evidence");
    requireMatchingWorkspaceEvidence(record.workspace_evidence, "workspace_evidence");

    if (record.release_recommendation !== "ready_for_release") {
      throw new ArtifactValidationError(
        "ARTIFACT_FIELD_TYPE",
        "release_recommendation",
        "pass verification_result requires release_recommendation=ready_for_release",
      );
    }
  }

  if (artifact_kind === "verification_result" && normalized.status === "failed_retryable") {
    objectValue(record.review, "review");
    const failureOwner = stringValue(record.failure_owner, "failure_owner");
    if (failureOwner === "implementation") {
      requireNonEmptyStringArray(record.feedback_for_implementation, "feedback_for_implementation");
    } else if (failureOwner === "release") {
      requireNonEmptyStringArray(record.feedback_for_release, "feedback_for_release");
    } else {
      throw new ArtifactValidationError(
        "ARTIFACT_FIELD_TYPE",
        "failure_owner",
        "failure_owner must be implementation or release",
      );
    }
    if (record.browser_evidence !== undefined) {
      const browserEvidence = objectValue(record.browser_evidence, "browser_evidence");
      requireBrowserScreenshotsWhenRan(browserEvidence, "browser_evidence");
    }
  }

  if (artifact_kind === "release_result" && normalized.status === "success") {
    numberValue(record.pr_number, "pr_number");
    const mergeStatus = stringValue(record.merge_status, "merge_status");
    if (mergeStatus !== "merged") {
      throw new ArtifactValidationError("ARTIFACT_MERGE_NOT_CONFIRMED", "merge_status", "release success requires merge_status=merged");
    }
    requireString(record.merged_sha, "merged_sha");
  }

  if (artifact_kind === "release_result" && normalized.status === "completed") {
    const release = objectValue(record.release, "release");
    if (booleanValue(release.confirmed, "release.confirmed") !== true) {
      throw new ArtifactValidationError(
        "ARTIFACT_MERGE_NOT_CONFIRMED",
        "release.confirmed",
        "release completed requires release.confirmed=true",
      );
    }
    requireString(release.merge_commit, "release.merge_commit");
    const localSync = objectValue(release.local_sync, "release.local_sync");
    requireString(localSync.base_branch, "release.local_sync.base_branch");
    if (booleanValue(localSync.synced, "release.local_sync.synced") !== true) {
      throw new ArtifactValidationError(
        "ARTIFACT_MERGE_NOT_CONFIRMED",
        "release.local_sync.synced",
        "release completed requires release.local_sync.synced=true",
      );
    }
    requireString(localSync.local_head, "release.local_sync.local_head");
    requireString(localSync.remote_head, "release.local_sync.remote_head");
    if (booleanValue(localSync.matches_remote, "release.local_sync.matches_remote") !== true) {
      throw new ArtifactValidationError(
        "ARTIFACT_MERGE_NOT_CONFIRMED",
        "release.local_sync.matches_remote",
        "release completed requires release.local_sync.matches_remote=true",
      );
    }
    const repoRootSync = objectValue(release.repo_root_sync, "release.repo_root_sync");
    const repoRootSyncStatus = stringValue(repoRootSync.status, "release.repo_root_sync.status");
    if (!["synced", "skipped", "failed_retryable"].includes(repoRootSyncStatus)) {
      throw new ArtifactValidationError(
        "ARTIFACT_FIELD_TYPE",
        "release.repo_root_sync.status",
        "release.repo_root_sync.status must be synced, skipped, or failed_retryable",
      );
    }
    if (repoRootSyncStatus === "synced") {
      requireString(repoRootSync.local_head, "release.repo_root_sync.local_head");
      requireString(repoRootSync.remote_head, "release.repo_root_sync.remote_head");
      if (booleanValue(repoRootSync.matches_remote, "release.repo_root_sync.matches_remote") !== true) {
        throw new ArtifactValidationError(
          "ARTIFACT_MERGE_NOT_CONFIRMED",
          "release.repo_root_sync.matches_remote",
          "release completed requires release.repo_root_sync.matches_remote=true when status=synced",
        );
      }
    } else {
      requireString(repoRootSync.reason, "release.repo_root_sync.reason");
    }
    const worktreeCleanup = objectValue(release.worktree_cleanup, "release.worktree_cleanup");
    requireString(worktreeCleanup.path, "release.worktree_cleanup.path");
    if (booleanValue(worktreeCleanup.removed, "release.worktree_cleanup.removed") !== true) {
      throw new ArtifactValidationError(
        "ARTIFACT_MERGE_NOT_CONFIRMED",
        "release.worktree_cleanup.removed",
        "release completed requires release.worktree_cleanup.removed=true",
      );
    }
    if (booleanValue(worktreeCleanup.path_exists_after, "release.worktree_cleanup.path_exists_after") !== false) {
      throw new ArtifactValidationError(
        "ARTIFACT_MERGE_NOT_CONFIRMED",
        "release.worktree_cleanup.path_exists_after",
        "release completed requires release.worktree_cleanup.path_exists_after=false",
      );
    }
    if (booleanValue(worktreeCleanup.git_worktree_list_contains_path_after, "release.worktree_cleanup.git_worktree_list_contains_path_after") !== false) {
      throw new ArtifactValidationError(
        "ARTIFACT_MERGE_NOT_CONFIRMED",
        "release.worktree_cleanup.git_worktree_list_contains_path_after",
        "release completed requires release.worktree_cleanup.git_worktree_list_contains_path_after=false",
      );
    }
    const issueUpdate = objectValue(record.issue_update, "issue_update");
    requireString(issueUpdate.comment_summary, "issue_update.comment_summary");
    requireArray(record.evidence, "evidence");
  }

  if (customSchema) {
    for (const field of customSchema.required_fields) {
      if (record[field] === undefined) {
        throw new ArtifactValidationError("ARTIFACT_MISSING_FIELD", field, `${field} is required by workflow artifact schema`);
      }
    }
  }

  return normalized;
}

export function artifactRejectionHistory(issueId: string, rejection: Record<string, unknown>): HistoryEntry {
  return {
    event_type: "artifact_rejected",
    payload: {
      issue_id: issueId,
      artifact_kind: rejection.artifact_kind,
      role: rejection.role,
      reason: rejection.reason,
      path: rejection.path,
    },
  };
}

function validateManagedRootDecision(record: Record<string, unknown>): NormalizedArtifact {
  const identity = managedIdentity(record);
  const decisionId = compactStringValue(record.decision_id, "decision_id", 500);
  const decisionRound = numberValue(record.decision_round, "decision_round");
  if (!Number.isInteger(decisionRound) || decisionRound <= 0) {
    throw new ArtifactValidationError("ARTIFACT_FIELD_TYPE", "decision_round", "decision_round must be a positive integer");
  }
  const kind = stringValue(record.kind, "kind");
  if (!(["delegate", "correct", "pass", "blocked"] as string[]).includes(kind)) {
    throw new ArtifactValidationError("ARTIFACT_FIELD_TYPE", "kind", "kind must be delegate, correct, pass, or blocked");
  }
  optionalDigest(record.workflow_digest, "workflow_digest");
  optionalDigest(record.root_role_digest, "root_role_digest");

  if (kind === "delegate") {
    const tasks = boundedArray(record.tasks, "tasks", 100);
    if (tasks.length === 0) {
      throw new ArtifactValidationError("ARTIFACT_FIELD_TYPE", "tasks", "delegate decisions require at least one task");
    }
    const taskIds = new Set<string>();
    tasks.forEach((value, index) => {
      const task = objectValue(value, `tasks[${index}]`);
      requireExactKeys(task, [
        "task_id", "title", "objective", "profile", "required", "depends_on", "read_scope", "write_scope", "timeout_seconds", "expected_result",
      ], `tasks[${index}]`);
      const taskId = compactStringValue(task.task_id, `tasks[${index}].task_id`, 500);
      if (taskIds.has(taskId)) {
        throw new ArtifactValidationError("ARTIFACT_FIELD_TYPE", `tasks[${index}].task_id`, "task ids must be unique");
      }
      taskIds.add(taskId);
      compactStringValue(task.title, `tasks[${index}].title`, 1_000);
      compactStringValue(task.objective, `tasks[${index}].objective`, 5_000);
      compactStringValue(task.profile, `tasks[${index}].profile`, 500);
      booleanValue(task.required, `tasks[${index}].required`);
      boundedStringArray(task.depends_on, `tasks[${index}].depends_on`, 100);
      boundedStringArray(task.read_scope, `tasks[${index}].read_scope`, 100);
      boundedStringArray(task.write_scope, `tasks[${index}].write_scope`, 100);
      const timeout = numberValue(task.timeout_seconds, `tasks[${index}].timeout_seconds`);
      if (!Number.isInteger(timeout) || timeout <= 0) {
        throw new ArtifactValidationError("ARTIFACT_FIELD_TYPE", `tasks[${index}].timeout_seconds`, "timeout_seconds must be a positive integer");
      }
      if (task.expected_result !== "task_result") {
        throw new ArtifactValidationError("ARTIFACT_FIELD_TYPE", `tasks[${index}].expected_result`, "expected_result must be task_result");
      }
    });
  }

  if (kind === "correct") {
    compactStringValue(record.assessment_id, "assessment_id", 500);
    const actions = boundedArray(record.actions, "actions", 100);
    if (actions.length === 0) {
      throw new ArtifactValidationError("ARTIFACT_FIELD_TYPE", "actions", "correct decisions require actions");
    }
    actions.forEach((value, index) => {
      const action = objectValue(value, `actions[${index}]`);
      compactStringValue(action.task_id, `actions[${index}].task_id`, 500);
      compactStringValue(action.target_run_id, `actions[${index}].target_run_id`, 500);
      if (action.mode !== "resume" && action.mode !== "replace") {
        throw new ArtifactValidationError("ARTIFACT_FIELD_TYPE", `actions[${index}].mode`, "mode must be resume or replace");
      }
      compactStringValue(action.reason, `actions[${index}].reason`, 5_000);
      boundedStringArray(action.required_corrections, `actions[${index}].required_corrections`, 100);
      nonEmptyEvidenceRefs(action.evidence_refs, `actions[${index}].evidence_refs`);
    });
  }

  if (kind === "pass") {
    const assessment = objectValue(record.assessment, "assessment");
    compactStringValue(assessment.assessment_id, "assessment.assessment_id", 500);
    const requirements = boundedArray(assessment.requirements, "assessment.requirements", 100);
    if (requirements.length === 0) {
      throw new ArtifactValidationError("ARTIFACT_FIELD_TYPE", "assessment.requirements", "pass decisions require assessment requirements");
    }
    requirements.forEach((value, index) => {
      const requirement = objectValue(value, `assessment.requirements[${index}]`);
      compactStringValue(requirement.id, `assessment.requirements[${index}].id`, 500);
      if (!(["pass", "fail", "blocked", "not_run"] as string[]).includes(stringValue(requirement.status, `assessment.requirements[${index}].status`))) {
        throw new ArtifactValidationError("ARTIFACT_FIELD_TYPE", `assessment.requirements[${index}].status`, "invalid requirement status");
      }
      nonEmptyEvidenceRefs(requirement.evidence_refs, `assessment.requirements[${index}].evidence_refs`);
    });
    boundedStringArray(assessment.task_results_reviewed, "assessment.task_results_reviewed", 100);
    boundedStringArray(assessment.unresolved_defects, "assessment.unresolved_defects", 100);
    compactStringValue(assessment.risk_summary, "assessment.risk_summary", 5_000);
    if (!(["advance", "retry", "return", "block", "fail"] as string[]).includes(stringValue(assessment.recommendation, "assessment.recommendation"))) {
      throw new ArtifactValidationError("ARTIFACT_FIELD_TYPE", "assessment.recommendation", "invalid assessment recommendation");
    }
    const stageArtifact = objectValue(record.stage_artifact, "stage_artifact");
    compactStringValue(stageArtifact.artifact_kind, "stage_artifact.artifact_kind", 500);
    compactStringValue(stageArtifact.status, "stage_artifact.status", 500);
    compactStringValue(stageArtifact.summary, "stage_artifact.summary", 5_000);
    nonEmptyEvidenceRefs(stageArtifact.evidence_refs, "stage_artifact.evidence_refs");
    if (stageArtifact.failure_owner !== undefined) compactStringValue(stageArtifact.failure_owner, "stage_artifact.failure_owner", 500);
  }

  if (kind === "blocked") {
    compactStringValue(record.reason, "reason", 5_000);
    booleanValue(record.retryable, "retryable");
    nonEmptyEvidenceRefs(record.evidence_refs, "evidence_refs");
    compactStringValue(record.recommended_operator_action, "recommended_operator_action", 5_000);
  }

  return {
    ...identity,
    artifact_kind: "root_decision",
    role: "managed_root",
    status: kind === "blocked" ? "blocked" : "success",
    summary: `Managed root decision ${decisionId}`,
    retryable: kind === "blocked" ? Boolean(record.retryable) : false,
    payload: record,
  };
}

function validateManagedTaskResult(record: Record<string, unknown>): NormalizedArtifact {
  const identity = managedIdentity(record);
  compactStringValue(record.task_id, "task_id", 500);
  compactStringValue(record.run_id, "run_id", 500);
  const profile = compactStringValue(record.profile, "profile", 500);
  optionalDigest(record.profile_digest, "profile_digest");
  optionalDigest(record.workflow_digest, "workflow_digest");
  const taskStatus = stringValue(record.status, "status");
  if (!(["succeeded", "blocked", "failed_retryable", "failed_terminal"] as string[]).includes(taskStatus)) {
    throw new ArtifactValidationError("ARTIFACT_FIELD_TYPE", "status", "invalid task result status");
  }
  const summary = compactStringValue(record.summary, "summary", 5_000);
  nonEmptyEvidenceRefs(record.evidence_refs, "evidence_refs");
  if (record.changed_files !== undefined) boundedStringArray(record.changed_files, "changed_files", 1_000);
  if (record.commands_run !== undefined) {
    boundedArray(record.commands_run, "commands_run", 100).forEach((value, index) => {
      const command = objectValue(value, `commands_run[${index}]`);
      compactStringValue(command.command, `commands_run[${index}].command`, 5_000);
      if (!(["passed", "failed", "skipped"] as string[]).includes(stringValue(command.status, `commands_run[${index}].status`))) {
        throw new ArtifactValidationError("ARTIFACT_FIELD_TYPE", `commands_run[${index}].status`, "invalid command status");
      }
      if (command.evidence_ref !== undefined) compactStringValue(command.evidence_ref, `commands_run[${index}].evidence_ref`, 500);
    });
  }
  return {
    ...identity,
    artifact_kind: "task_result",
    role: profile,
    status: taskStatus === "succeeded" ? "success" : taskStatus,
    summary,
    retryable: taskStatus === "blocked" || taskStatus === "failed_retryable",
    payload: record,
  };
}

function managedIdentity(record: Record<string, unknown>): Omit<NormalizedArtifact, "artifact_kind" | "role" | "status" | "summary" | "retryable" | "payload"> {
  const schemaVersion = stringValue(record.schema_version, "schema_version");
  if (schemaVersion !== "1.0") {
    throw new ArtifactValidationError("ARTIFACT_FIELD_TYPE", "schema_version", "managed artifacts require schema_version 1.0");
  }
  const issueNumber = numberValue(record.issue_number, "issue_number");
  if (!Number.isInteger(issueNumber) || issueNumber <= 0) {
    throw new ArtifactValidationError("ARTIFACT_FIELD_TYPE", "issue_number", "issue_number must be a positive integer");
  }
  compactStringValue(record.stage, "stage", 500);
  compactStringValue(record.stage_session_id, "stage_session_id", 500);
  return {
    schema_version: schemaVersion,
    issue_number: issueNumber,
    observed_at: isoDateValue(record.observed_at, "observed_at"),
  };
}

function optionalDigest(value: unknown, path: string): void {
  if (value === undefined) return;
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value)) {
    throw new ArtifactValidationError("ARTIFACT_FIELD_TYPE", path, `${path} must be a SHA-256-shaped digest`);
  }
}

function boundedArray(value: unknown, path: string, maxLength: number): unknown[] {
  const array = requireArray(value, path);
  if (array.length > maxLength) {
    throw new ArtifactValidationError("ARTIFACT_FIELD_TOO_LARGE", path, `${path} must contain at most ${maxLength} entries`);
  }
  return array;
}

function boundedStringArray(value: unknown, path: string, maxLength: number): string[] {
  const values = requireStringArray(boundedArray(value, path, maxLength), path);
  if (values.some((value) => value.length === 0 || value.length > 5_000)) {
    throw new ArtifactValidationError("ARTIFACT_FIELD_TYPE", path, `${path} must contain bounded non-empty strings`);
  }
  return values;
}

function nonEmptyEvidenceRefs(value: unknown, path: string): string[] {
  const refs = boundedStringArray(value, path, 100);
  if (refs.length === 0) {
    throw new ArtifactValidationError("ARTIFACT_FIELD_TYPE", path, `${path} must include evidence references`);
  }
  return refs;
}

function objectValue(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new ArtifactValidationError(
      value === undefined ? "ARTIFACT_MISSING_FIELD" : "ARTIFACT_FIELD_TYPE",
      path,
      `${path} must be an object`,
    );
  }
  return value as Record<string, unknown>;
}

function stringValue(value: unknown, path: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new ArtifactValidationError(
      value === undefined ? "ARTIFACT_MISSING_FIELD" : "ARTIFACT_FIELD_TYPE",
      path,
      `${path} must be a non-empty string`,
    );
  }
  return value;
}

function requireString(value: unknown, path: string): void {
  stringValue(value, path);
}

function rejectSecretValues(value: unknown, path: string): void {
  if (typeof value === "string") {
    if (redactSecrets(value) !== value || /\bsk-[A-Za-z0-9_-]{20,}\b/.test(value)) {
      throw new ArtifactValidationError("ARTIFACT_SECRET_VALUE", path, `${path} contains a secret-shaped value`);
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => rejectSecretValues(item, `${path}[${index}]`));
    return;
  }
  if (typeof value === "object" && value !== null) {
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      rejectSecretValues(nested, `${path}.${key}`);
    }
  }
}

function rejectRawFields(value: unknown, path: string): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => rejectRawFields(item, `${path}[${index}]`));
    return;
  }
  if (typeof value !== "object" || value === null) return;
  for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
    const keyPath = path === "artifact" ? key : `${path}.${key}`;
    if (rawLogFields.has(key.toLowerCase())) {
      throw new ArtifactValidationError("ARTIFACT_RAW_LOG_REJECTED", keyPath, `${key} is not allowed in artifact payloads`);
    }
    rejectRawFields(nested, keyPath);
  }
}

function requireExactKeys(record: Record<string, unknown>, allowedKeys: string[], path: string): void {
  if (Object.keys(record).some((key) => !allowedKeys.includes(key))) {
    throw new ArtifactValidationError("ARTIFACT_FIELD_TYPE", path, `${path} contains unknown fields`);
  }
}

function compactStringValue(value: unknown, path: string, maxLength: number): string {
  const text = stringValue(value, path);
  if (text.length > maxLength) {
    throw new ArtifactValidationError("ARTIFACT_FIELD_TOO_LARGE", path, `${path} must be at most ${maxLength} characters`);
  }
  return text;
}

function numberValue(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new ArtifactValidationError(
      value === undefined ? "ARTIFACT_MISSING_FIELD" : "ARTIFACT_FIELD_TYPE",
      path,
      `${path} must be a number`,
    );
  }
  return value;
}

function booleanValue(value: unknown, path: string): boolean {
  if (typeof value !== "boolean") {
    throw new ArtifactValidationError(
      value === undefined ? "ARTIFACT_MISSING_FIELD" : "ARTIFACT_FIELD_TYPE",
      path,
      `${path} must be a boolean`,
    );
  }
  return value;
}

function isoDateValue(value: unknown, path: string): string {
  const text = stringValue(value, path);
  if (Number.isNaN(Date.parse(text))) {
    throw new ArtifactValidationError("ARTIFACT_FIELD_TYPE", path, `${path} must be an ISO timestamp`);
  }
  return text;
}

function requireArray(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value)) {
    throw new ArtifactValidationError(
      value === undefined ? "ARTIFACT_MISSING_FIELD" : "ARTIFACT_FIELD_TYPE",
      path,
      `${path} must be an array`,
    );
  }
  return value;
}

function requireStringArray(value: unknown, path: string): string[] {
  const array = requireArray(value, path);
  if (!array.every((item) => typeof item === "string")) {
    throw new ArtifactValidationError("ARTIFACT_FIELD_TYPE", path, `${path} must be an array of strings`);
  }
  return array as string[];
}

function requireNonEmptyStringArray(value: unknown, path: string): string[] {
  const array = requireStringArray(value, path);
  if (array.length === 0 || array.some((item) => item.trim().length === 0)) {
    throw new ArtifactValidationError("ARTIFACT_FIELD_TYPE", path, `${path} must include at least one non-empty string`);
  }
  return array;
}

function requireBrowserScreenshotsWhenRan(browserEvidence: Record<string, unknown>, path: string): void {
  if (browserEvidence.required === true && booleanValue(browserEvidence.ran, `${path}.ran`) === true) {
    try {
      requireNonEmptyStringArray(browserEvidence.screenshots, `${path}.screenshots`);
    } catch (error) {
      if (error instanceof ArtifactValidationError) {
        throw new ArtifactValidationError(
          "ARTIFACT_BROWSER_EVIDENCE_REQUIRED",
          `${path}.screenshots`,
          "browser evidence must include at least one screenshot or evidence image path",
        );
      }
      throw error;
    }
  }
}

function requireMatchingWorkspaceEvidence(value: unknown, path: string): void {
  const workspace = objectValue(value, path);
  requireString(workspace.path_checked, `${path}.path_checked`);
  requireString(workspace.expected_branch, `${path}.expected_branch`);
  requireString(workspace.observed_branch, `${path}.observed_branch`);
  requireString(workspace.expected_head_sha, `${path}.expected_head_sha`);
  requireString(workspace.observed_head_sha, `${path}.observed_head_sha`);
  if (booleanValue(workspace.matches_expected, `${path}.matches_expected`) !== true) {
    throw new ArtifactValidationError("ARTIFACT_FIELD_TYPE", `${path}.matches_expected`, `${path}.matches_expected must be true`);
  }
}
