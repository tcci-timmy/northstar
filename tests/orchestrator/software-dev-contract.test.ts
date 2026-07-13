import test from "node:test";
import assert from "node:assert/strict";
import {
  buildSoftwareDevAgentPrompt,
  buildSoftwareDevAgentTask,
  buildSoftwareDevManagedChildPrompt,
  buildSoftwareDevManagedRootPrompt,
  parseSoftwareDevAgentResult,
} from "../../src/orchestrator/software-dev-contract.ts";
import { describeProductionComposition } from "../../src/orchestrator/production-factory.ts";

test("production factory selects managed supervisor only for workflow v3 Pi", () => {
  assert.deepEqual(describeProductionComposition({ host: "pi", workflowVersion: "3.0" }), {
    execution: "managed_stage_supervisor",
    host: "pi",
  });
});

test("workflow v2 keeps the existing software-dev worker path", () => {
  assert.deepEqual(describeProductionComposition({ host: "codex", workflowVersion: "2.0" }), {
    execution: "software_dev_worker",
    host: "codex",
  });
});

test("managed prompts require evidence from the authoritative current revision", () => {
  const executionContext = {
    issue: { id: "github:431", number: 431, title: "Qualify current revision", source_url: "https://github.com/owner/repo/issues/431" },
    repository: { name: "owner/repo", url: "https://github.com/owner/repo", base_branch: "trunk" },
    workspace: {
      project_root_path: "/workspace/repo",
      stage_execution_directory: "/workspace/repo/.northstar/runtime/stage-roots/stage-github-431-quality-gate-1",
      expected_branch: "northstar/431",
      issue_worktree_path_hint: "/workspace/repo/.northstar/runtime/worktrees/issue-431-qualify-current-revision",
    },
    authorized_profiles: [
      { name: "auditor", tools: ["read", "bash"], workspace_mode: "read_only" as const },
    ],
    selected_profile: { name: "auditor", tools: ["read", "bash"], workspace_mode: "read_only" as const },
    permissions: { release_mutations_allowed: false, release_operations_owner: "publisher" },
  };
  const rootPrompt = buildSoftwareDevManagedRootPrompt({
    acceptanceCriteria: ["Verify the delivered behavior."],
    allowedProfiles: ["tester"],
    runtimeLimits: {
      rootTimeoutSeconds: 300,
      childTimeoutSeconds: 120,
      maxTasks: 2,
      maxParallel: 1,
      maxDepth: 1,
      decisionRetryAttempts: 2,
    },
    candidateArtifactKinds: ["verification_result"],
    executionContext,
  });
  const childPrompt = buildSoftwareDevManagedChildPrompt({
    taskId: "verify-current-target",
    stage: "quality-gate",
    profile: "tester",
    objective: "Run the required checks against the delivered revision.",
    readScope: ["repository"],
    writeScope: [],
    timeoutSeconds: 120,
    acceptanceCriteria: ["Required checks pass on the delivered revision."],
    executionContext,
  });

  assert.match(rootPrompt, /authoritative current revision at execution time/);
  assert.match(rootPrompt, /stale local checkout.*cannot support a pass/i);
  assert.match(childPrompt, /resolve its authoritative current revision immediately before running checks/);
  assert.match(childPrompt, /Do not report succeeded from a stale local checkout/);
  assert.match(childPrompt, /disposable checkout outside the managed workspace/);
  assert.match(rootPrompt, /"release_mutations_allowed": false/);
  assert.match(rootPrompt, /profile without bash cannot perform command-line, git, or live remote checks/i);
  assert.match(childPrompt, /Never infer the issue branch or pull request from the process current directory/);
  assert.match(childPrompt, /"expected_branch": "northstar\/431"/);
  assert.match(childPrompt, /must not merge it, closing the issue|does not authorize merging it/);
});

test("builds implementation task envelope with agent-owned git boundary", () => {
  const task = buildSoftwareDevAgentTask({
    taskKind: "implementation",
    runId: "northstar-production",
    issueId: "github:123",
    stage: "implementation",
    attempt: 1,
    repo: {
      provider: "github",
      name: "owner/repo",
      url: "https://github.com/owner/repo",
      base_branch: "main",
    },
    workspace: {
      workspace_uri: "agent-owned://codex/northstar-production/issue-123-add-todo-filter",
      branch: "northstar/123",
      worktree_path_hint: ".northstar/runtime/worktrees/issue-123-add-todo-filter",
    },
    issue: {
      number: 123,
      title: "Add todo filter",
      body: "Acceptance criteria",
      url: "https://github.com/owner/repo/issues/123",
    },
    expectedArtifactKind: "implementation_result",
  });

  assert.equal(task.policy.git_is_agent_owned, true);
  assert.equal(task.policy.implementation_worker_must_create_worktree, true);
  assert.equal(task.policy.implementation_worker_must_create_branch, true);
  assert.equal(task.policy.implementation_worker_owns_commit_push_pr, true);
  assert.equal(task.policy.release_worker_owns_merge, true);
  assert.equal(task.policy.release_worker_owns_local_base_branch_sync, true);
  assert.equal(task.policy.release_worker_owns_worktree_cleanup, true);
  assert.equal(task.policy.northstar_will_not_run_git, true);
  assert.equal(task.workspace.branch, "northstar/123");
  assert.equal(task.expected_output.artifact_kind, "implementation_result");
});

test("release prompt requires release worker to sync local code and remove issue worktree", () => {
  const task = buildSoftwareDevAgentTask({
    taskKind: "release",
    runId: "northstar-production",
    issueId: "github:123",
    stage: "release",
    attempt: 1,
    repo: {
      provider: "github",
      name: "owner/repo",
      url: "https://github.com/owner/repo",
      base_branch: "main",
    },
    workspace: {
      workspace_uri: "agent-owned://codex/northstar-production/issue-123-add-todo-filter",
      branch: "northstar/123",
      worktree_path_hint: ".northstar/runtime/worktrees/issue-123-add-todo-filter",
    },
    issue: {
      number: 123,
      title: "Add todo filter",
      body: "Acceptance criteria",
      url: "https://github.com/owner/repo/issues/123",
    },
    expectedArtifactKind: "release_result",
  });

  const prompt = buildSoftwareDevAgentPrompt(task);

  assert.match(prompt, /release worker subagent owns release git operations/i);
  assert.match(prompt, /merging the pull request into task\.repo\.base_branch/i);
  assert.match(prompt, /syncing the local base branch to the remote base branch/i);
  assert.match(prompt, /removing the issue worktree/i);
  assert.match(prompt, /"release_worker_owns_local_base_branch_sync": true/);
  assert.match(prompt, /"release_worker_owns_worktree_cleanup": true/);
});

test("parses exact JSON agent result and rejects markdown", () => {
  const artifact = parseSoftwareDevAgentResult(
    JSON.stringify({
      schema_version: "1.0",
      artifact_kind: "verification_result",
      status: "failed_retryable",
      retryable: true,
      issue_number: 123,
      role: "verifier_agent",
      observed_at: "2026-06-03T12:30:00.000Z",
      summary: "Functional review failed.",
      review: {
        requirements_passed: false,
        code_review_passed: false,
        findings: [{ severity: "high", area: "functional", summary: "Completed filter still shows active todos." }],
      },
      failure_owner: "implementation",
      feedback_for_implementation: ["Fix completed filter."],
      next_action: "return_to_implementation",
    }),
    {
      expectedArtifactKind: "verification_result",
      issueNumber: 123,
      role: "verifier_agent",
    },
  );

  assert.equal(artifact.status, "failed_retryable");

  assert.throws(
    () => parseSoftwareDevAgentResult("```json\n{}\n```", {
      expectedArtifactKind: "verification_result",
      issueNumber: 123,
      role: "verifier_agent",
    }),
    /agent result must be exactly one JSON object/,
  );
});
