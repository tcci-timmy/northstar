import {
  validateArtifactPayload,
  type NormalizedArtifact,
} from "../runtime/artifacts.ts";

export type SoftwareDevTaskKind = "implementation" | "verification" | "release";
export type SoftwareDevArtifactKind = "implementation_result" | "verification_result" | "release_result";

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
  issue: {
    number: number;
    title: string;
    body: string;
    url: string;
  };
  policy: {
    git_is_agent_owned: true;
    northstar_will_not_create_worktree: true;
    northstar_will_not_commit_or_push: true;
    northstar_will_not_create_or_merge_pr: true;
    northstar_will_not_validate_git_state: true;
  };
  expected_output: {
    artifact_kind: SoftwareDevArtifactKind;
    format: "json_object_only";
  };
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
  issue: SoftwareDevAgentTask["issue"];
  expectedArtifactKind: SoftwareDevArtifactKind;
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
    issue: input.issue,
    policy: {
      git_is_agent_owned: true,
      northstar_will_not_create_worktree: true,
      northstar_will_not_commit_or_push: true,
      northstar_will_not_create_or_merge_pr: true,
      northstar_will_not_validate_git_state: true,
    },
    expected_output: {
      artifact_kind: input.expectedArtifactKind,
      format: "json_object_only",
    },
  };
}

export function buildSoftwareDevAgentPrompt(task: SoftwareDevAgentTask): string {
  return [
    "You are executing a Northstar software-development workflow stage.",
    "You own all git/repo/workspace operations. Northstar will not create worktrees, branches, commits, PRs, merges, or validate git state.",
    "Return exactly one JSON object matching the expected schema. No Markdown fences and no prose outside JSON.",
    "Do not include raw transcripts, raw browser traces, terminal logs, full logs, or secrets.",
    "Task JSON:",
    JSON.stringify(task, null, 2),
  ].join("\n");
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
