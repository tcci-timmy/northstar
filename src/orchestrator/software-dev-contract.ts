import {
  validateArtifactPayload,
  type NormalizedArtifact,
} from "../runtime/artifacts.ts";
import type { WorkspaceMode } from "../types/managed-agent.ts";

export type SoftwareDevTaskKind = "implementation" | "verification" | "release";
export type SoftwareDevArtifactKind = "implementation_result" | "verification_result" | "release_result";

export interface ManagedRootPromptInput {
  acceptanceCriteria: readonly string[];
  allowedProfiles: readonly string[];
  runtimeLimits: {
    rootTimeoutSeconds: number;
    childTimeoutSeconds: number;
    maxTasks: number;
    maxParallel: number;
    maxDepth: number;
    decisionRetryAttempts: number;
  };
  priorEvidence?: readonly string[];
  candidateArtifactKinds: readonly SoftwareDevArtifactKind[];
  executionContext?: ManagedSoftwareDevExecutionContext;
}

export interface ManagedSoftwareDevExecutionContext {
  issue: {
    id: string;
    number: number;
    title?: string;
    source_url?: string;
  };
  repository: {
    name: string;
    url: string;
    base_branch: string;
  };
  workspace: {
    project_root_path: string;
    stage_execution_directory: string;
    expected_branch: string;
    issue_worktree_path_hint: string;
  };
  authorized_profiles: Array<{
    name: string;
    tools: string[];
    workspace_mode: WorkspaceMode;
  }>;
  selected_profile?: {
    name: string;
    tools: string[];
    workspace_mode: WorkspaceMode;
  };
  permissions: {
    release_mutations_allowed: boolean;
    release_operations_owner?: string;
  };
}

export interface ManagedRootEnvelope {
  envelope_version: "1.0";
  locked_acceptance_criteria: string[];
  allowed_profiles: string[];
  runtime_limits: ManagedRootPromptInput["runtimeLimits"];
  compact_prior_evidence: string[];
  locked_execution_context?: ManagedSoftwareDevExecutionContext;
  expected_root_decision: {
    artifact_kind: "root_decision";
    allowed_kinds: ["delegate", "correct", "pass", "blocked"];
    pass_requires_assessment: true;
    candidate_stage_artifact_kinds: string[];
  };
}

export interface SoftwareDevAgentTask {
  schema_version: "1.0";
  task_kind: SoftwareDevTaskKind;
  northstar: {
    run_id: string;
    issue_id: string;
    stage: string;
    attempt: number;
  };
  repo: {
    provider: "github";
    name: string;
    url: string;
    base_branch: string;
  };
  workspace: {
    workspace_uri: string;
    branch: string;
    worktree_path_hint: string;
    project_root_path?: string;
    sync_worktree_path_hint?: string;
  };
  issue: {
    number: number;
    title: string;
    body: string;
    url: string;
  };
  policy: {
    git_is_agent_owned: true;
    implementation_worker_must_create_worktree: true;
    implementation_worker_must_create_branch: true;
    implementation_worker_owns_commit_push_pr: true;
    release_worker_owns_merge: true;
    release_worker_owns_local_base_branch_sync: true;
    release_worker_owns_worktree_cleanup: true;
    northstar_will_not_run_git: true;
    northstar_will_not_commit_or_push: true;
    northstar_will_not_create_or_merge_pr: true;
    northstar_will_validate_reported_artifacts: true;
  };
  expected_output: {
    artifact_kind: SoftwareDevArtifactKind;
    format: "json_object_only";
  };
  managed_root?: ManagedRootEnvelope;
}

export interface SoftwareDevAgentTaskInput {
  task_json: SoftwareDevAgentTask;
  prompt: string;
  expected_artifact_kind: SoftwareDevArtifactKind;
}

export function buildSoftwareDevAgentTask(input: {
  taskKind: SoftwareDevTaskKind;
  runId: string;
  issueId: string;
  stage: string;
  attempt: number;
  repo: SoftwareDevAgentTask["repo"];
  workspace: SoftwareDevAgentTask["workspace"];
  issue: SoftwareDevAgentTask["issue"];
  expectedArtifactKind: SoftwareDevArtifactKind;
  managedRoot?: ManagedRootEnvelope;
}): SoftwareDevAgentTask {
  return {
    schema_version: "1.0",
    task_kind: input.taskKind,
    northstar: {
      run_id: input.runId,
      issue_id: input.issueId,
      stage: input.stage,
      attempt: input.attempt,
    },
    repo: input.repo,
    workspace: input.workspace,
    issue: input.issue,
    policy: {
      git_is_agent_owned: true,
      implementation_worker_must_create_worktree: true,
      implementation_worker_must_create_branch: true,
      implementation_worker_owns_commit_push_pr: true,
      release_worker_owns_merge: true,
      release_worker_owns_local_base_branch_sync: true,
      release_worker_owns_worktree_cleanup: true,
      northstar_will_not_run_git: true,
      northstar_will_not_commit_or_push: true,
      northstar_will_not_create_or_merge_pr: true,
      northstar_will_validate_reported_artifacts: true,
    },
    expected_output: {
      artifact_kind: input.expectedArtifactKind,
      format: "json_object_only",
    },
    ...(input.managedRoot ? { managed_root: input.managedRoot } : {}),
  };
}

export function buildSoftwareDevAgentPrompt(task: SoftwareDevAgentTask): string {
  return [
    "You are executing a Northstar software-development workflow stage.",
    ...gitOwnershipInstructions(task),
    "Return exactly one JSON object matching the expected schema. No Markdown fences and no prose outside JSON.",
    "Do not include raw transcripts, raw browser traces, terminal logs, full logs, or secrets.",
    ...(task.managed_root ? [
      "The managed-root envelope is locked. Do not widen acceptance criteria, profiles, tools, or runtime limits.",
      "A root pass must include assessment evidence and a candidate stage artifact of an allowed kind.",
    ] : []),
    "Task JSON:",
    JSON.stringify(task, null, 2),
  ].join("\n");
}

export function buildSoftwareDevManagedRootPrompt(input: ManagedRootPromptInput): string {
  const envelope: ManagedRootEnvelope = {
    envelope_version: "1.0",
    locked_acceptance_criteria: boundedStrings(input.acceptanceCriteria),
    allowed_profiles: boundedStrings(input.allowedProfiles),
    runtime_limits: { ...input.runtimeLimits },
    compact_prior_evidence: boundedStrings(input.priorEvidence ?? []).slice(0, 12),
    ...(input.executionContext ? { locked_execution_context: structuredClone(input.executionContext) } : {}),
    expected_root_decision: {
      artifact_kind: "root_decision",
      allowed_kinds: ["delegate", "correct", "pass", "blocked"],
      pass_requires_assessment: true,
      candidate_stage_artifact_kinds: boundedStrings(input.candidateArtifactKinds),
    },
  };

  return [
    "You are the managed root for a Northstar software-development workflow stage.",
    "The following envelope is locked. Use only the listed profiles and runtime limits.",
    "Return the structured root_decision tool output; never use free-form final text as a decision.",
    "For pass, include assessment evidence plus a candidate stage artifact of an allowed kind.",
    "For any mutable external target, delegate checks that resolve its authoritative current revision at execution time and validate that exact revision.",
    "A stale local checkout or prior revision evidence cannot support a pass decision.",
    "Choose profiles from their locked tools and workspace modes. A profile without bash cannot perform command-line, git, or live remote checks.",
    "Plan only the current stage. When release_mutations_allowed is false, do not delegate merge, issue closure, base-branch sync, branch deletion, or release cleanup; those outcomes remain owned by the declared release role.",
    "Managed root envelope:",
    JSON.stringify(envelope, null, 2),
  ].join("\n");
}

export function buildSoftwareDevManagedChildPrompt(input: {
  taskId: string;
  stage: string;
  profile: string;
  objective: string;
  readScope: readonly string[];
  writeScope: readonly string[];
  timeoutSeconds: number;
  acceptanceCriteria: readonly string[];
  priorEvidence?: readonly string[];
  executionContext?: ManagedSoftwareDevExecutionContext;
}): string {
  return [
    "You are a managed child in a Northstar software-development workflow.",
    "The task envelope is locked. Stay within the declared objective, scopes, and timeout.",
    "Return the structured task_result tool output; do not use free-form final text as a result.",
    "If the objective validates a mutable target such as a branch, pull request, commit, deployment, or package, resolve its authoritative current revision immediately before running checks and validate that exact revision.",
    "Do not report succeeded from a stale local checkout or prior revision evidence. For read-only work, use a disposable checkout outside the managed workspace when necessary and remove it before returning.",
    "The locked execution context is runtime-authored. Never infer the issue branch or pull request from the process current directory or another task's checkout.",
    "stage_execution_directory is an identity-isolated command directory, not the issue checkout. Git edits must use expected_branch and issue_worktree_path_hint from the locked context.",
    "When release_mutations_allowed is false, creating or reusing a pull request does not authorize merging it, closing the issue, syncing the base branch, deleting branches, or release cleanup.",
    JSON.stringify({
      envelope_version: "1.0",
      task_id: input.taskId,
      stage: input.stage,
      profile: input.profile,
      objective: input.objective,
      read_scope: [...input.readScope],
      write_scope: [...input.writeScope],
      timeout_seconds: input.timeoutSeconds,
      locked_acceptance_criteria: boundedStrings(input.acceptanceCriteria),
      compact_prior_evidence: boundedStrings(input.priorEvidence ?? []).slice(0, 8),
      ...(input.executionContext ? { locked_execution_context: structuredClone(input.executionContext) } : {}),
      expected_output: { artifact_kind: "task_result", format: "json_object_only" },
    }, null, 2),
  ].join("\n");
}

export function softwareDevIssueSlug(issueNumber: number, title: string): string {
  const titleSlug = title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return titleSlug ? `issue-${issueNumber}-${titleSlug}` : `issue-${issueNumber}`;
}

function boundedStrings(values: readonly string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter((value) => value.length > 0))].slice(0, 32);
}

function gitOwnershipInstructions(task: SoftwareDevAgentTask): string[] {
  if (task.task_kind === "implementation") {
    return [
      "The implementation worker subagent owns git workspace setup. Create or reuse the issue worktree at task.workspace.worktree_path_hint and branch task.workspace.branch before editing files.",
      "Before creating a new issue worktree, fetch task.repo.base_branch from origin and base the issue branch on origin/task.repo.base_branch or the detached task.workspace.sync_worktree_path_hint HEAD. Do not create the issue branch from a stale project root main checkout.",
      "Record the base you used in workspace_evidence.base_source and workspace_evidence.base_commit before returning ready_for_verification.",
      "Do not checkout the local base branch in the issue worktree or sync workspace; keep base sync workspaces detached from origin/task.repo.base_branch so project root main being checked out does not block the agent flow.",
      "If the issue worktree already exists for a retry, inspect it and continue from it when it is on the expected branch. Only recreate the same hinted worktree when it is missing, corrupt, or on an unrecoverably wrong branch.",
      "Never reuse a worktree, branch, pull request, or pushed commit belonging to a different issue number. If the hinted worktree is on any branch other than task.workspace.branch, switch only after confirming it is the same issue branch; otherwise recreate the hinted worktree for this issue.",
      "Do not edit the repository root for implementation work. Work inside the issue worktree you create or reuse.",
      "The implementation worker subagent owns commit, push, and pull-request creation or reuse. Northstar will not run git.",
    ];
  }
  if (task.task_kind === "release") {
    return [
      "The release worker subagent owns release git operations, including verifying PR state, merging the pull request into task.repo.base_branch, syncing the local base branch to the remote base branch, removing the issue worktree, and reporting the merge commit.",
      "If the pull request is already merged during a retry, do not create another merge or new pull request. Reuse the merged PR state and continue with local base sync and issue worktree cleanup.",
      "After merge, sync task.workspace.sync_worktree_path_hint as a detached managed base workspace to origin/task.repo.base_branch and confirm release.local_sync.local_head equals release.local_sync.remote_head at the merge commit. This managed sync is required for completed.",
      "Also attempt a best-effort sync of task.workspace.project_root_path when it is clean, writable, and safe. Repo root sync failure must not block completed when the managed sync workspace is current.",
      "Report repo root sync separately as release.repo_root_sync with status synced, skipped, or failed_retryable. For skipped or failed_retryable, include a concise reason such as repo_root_dirty, git_metadata_readonly, branch_checked_out_elsewhere, or unsafe_to_update.",
      "Do not cd into task.workspace.worktree_path_hint during release cleanup; remove it from task.workspace.project_root_path so the release process is not trying to remove its own current working directory.",
      "After managed local/remote sync is confirmed, remove the issue worktree at task.workspace.worktree_path_hint.",
      "Before returning completed, self-check that release.local_sync head equals the remote merge commit, release.repo_root_sync is reported, and the reported issue worktree path no longer exists.",
      "Northstar will not run git, push, merge, sync local code, or remove worktrees on behalf of the release worker.",
    ];
  }
  return [
    "The verifier worker subagent must not mutate git state. Verify the pull request and reported workspace evidence only.",
    "Northstar will not run git during verification; report any git/workspace mismatch as verification feedback.",
  ];
}

export function parseSoftwareDevAgentResult(
  finalResponse: string,
  expected: {
    expectedArtifactKind: SoftwareDevArtifactKind;
    issueNumber: number;
    role: string;
  },
): NormalizedArtifact {
  const trimmed = finalResponse.trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) {
    throw new Error("agent result must be exactly one JSON object");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new Error("agent result must be exactly one JSON object");
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("agent result must be exactly one JSON object");
  }

  const record = parsed as Record<string, unknown>;
  if (record.artifact_kind !== expected.expectedArtifactKind) {
    throw new Error(`agent result artifact_kind must be ${expected.expectedArtifactKind}`);
  }
  if (record.issue_number !== expected.issueNumber) {
    throw new Error(`agent result issue_number must be ${expected.issueNumber}`);
  }
  if (record.role !== expected.role) {
    throw new Error(`agent result role must be ${expected.role}`);
  }

  return validateArtifactPayload(record);
}
