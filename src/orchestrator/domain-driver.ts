import { tmpdir } from "node:os";
import path from "node:path";
import type { HostCapabilityReport } from "../adapters/host/capabilities.ts";
import type { RuntimeContext } from "../types/control-plane.ts";
import type { RoleDefinition, WorkflowDefinition } from "../types/workflow.ts";

export interface StagePreparation {
  worktreePath: string;
  branch: string;
}

export interface PullRequestResult {
  prNumber: number;
  prUrl: string;
  branch: string;
  commitSha: string;
  workerArtifact?: Record<string, unknown>;
  verifierArtifact?: Record<string, unknown>;
}

export interface ReleaseSyncWorktreeResult {
  status: "synced" | "failed" | "skipped";
  path?: string;
  headCommit?: string;
  expectedCommit?: string;
  code?: string;
  lastError?: string;
  retryable?: boolean;
}

export interface ReleaseResult {
  confirmed: boolean;
  mergeSha: string;
  syncWorktree?: ReleaseSyncWorktreeResult;
  prNumber?: number;
  prUrl?: string;
  branch?: string;
  commitSha?: string;
  releaseArtifact?: Record<string, unknown>;
  issueUpdate?: Record<string, unknown>;
}

export interface ExternalCompletionResult {
  completed: boolean;
  prNumber?: number;
  prUrl?: string;
  branch?: string;
  commitSha?: string;
  mergeSha?: string;
}

export interface DomainIssueContext {
  id: string;
  number: number;
  title: string;
  body: string;
  sourceUrl: string;
}

export interface DomainWorkflowContext {
  id: string;
  domain?: string;
}

export interface DomainStageContext {
  name: string;
}

export interface DomainRoleContext {
  name: string;
  definition: RoleDefinition;
}

export interface DomainStreamSessionRecord {
  stream_adapter: HostCapabilityReport["host"];
  stream_session_id: string;
  stream_child_run_id?: string;
  stream_root_session_id?: string;
}

export interface DomainDriverContext {
  issue: DomainIssueContext;
  workflow: DomainWorkflowContext;
  stage: DomainStageContext;
  role: DomainRoleContext;
  runtimeContext: RuntimeContext;
  recordStreamSession?: (session: DomainStreamSessionRecord) => void | Promise<void>;
}

export interface FinalizeWorkerArtifactInput extends DomainDriverContext {
  branch: string;
  changedFiles: string[];
}

export interface ReleaseVerifiedItemInput extends DomainDriverContext {
  releaseMetadata?: Record<string, unknown>;
}

export interface RecoverVerifierArtifactInput extends DomainDriverContext {
  pullRequest: PullRequestResult;
}

export interface VerifyPullRequestInput extends DomainDriverContext {
  pullRequest: PullRequestResult;
}

export interface RecoverDispatchBlockInput extends DomainDriverContext {
  blocker: string;
  blockedErrorCode?: string;
}

export interface RefreshCompletedBaseInput extends DomainDriverContext {
  mergeSha: string;
}

export interface DomainDriver {
  prepareStage(input: DomainDriverContext): Promise<StagePreparation>;
  finalizeWorkerArtifact(input: FinalizeWorkerArtifactInput): Promise<PullRequestResult>;
  verifyPullRequest?(input: VerifyPullRequestInput): Promise<Record<string, unknown> | undefined>;
  releaseVerifiedItem(input: ReleaseVerifiedItemInput): Promise<ReleaseResult>;
  recoverVerifierArtifact?(input: RecoverVerifierArtifactInput): Promise<PullRequestResult>;
  recoverDispatchBlock?(input: RecoverDispatchBlockInput): Promise<{ recovered: boolean; note?: string } | undefined>;
  reconcileExternalCompletion?(input: DomainDriverContext): Promise<ExternalCompletionResult | undefined>;
  refreshCompletedBase?(input: RefreshCompletedBaseInput): Promise<ReleaseSyncWorktreeResult | undefined>;
}

export class FakeDomainDriver implements DomainDriver {
  readonly metrics = { domain_driver_dispatches: 0 };

  async prepareStage(input: DomainDriverContext): Promise<StagePreparation> {
    this.metrics.domain_driver_dispatches += 1;
    const issueSlug = input.issue.id.replace(/[^a-z0-9-]/gi, "-");
    return {
      worktreePath: path.join(tmpdir(), "northstar", issueSlug),
      branch: `northstar/${input.issue.number}-${input.stage.name}`,
    };
  }

  async finalizeWorkerArtifact(input: FinalizeWorkerArtifactInput): Promise<PullRequestResult> {
    this.metrics.domain_driver_dispatches += 1;
    const prNumber = 1;
    const prUrl = `https://github.test/${input.issue.id}/pull/${prNumber}`;
    const commitSha = "fake-commit-sha";
    return {
      prNumber,
      prUrl,
      branch: input.branch,
      commitSha,
      workerArtifact: {
        schema_version: "1.0",
        artifact_kind: "implementation_result",
        issue_number: input.issue.number,
        role: input.role.name,
        status: "ready_for_verification",
        observed_at: new Date().toISOString(),
        summary: "implementation complete",
        retryable: false,
        pr: {
          number: prNumber,
          url: prUrl,
          head_ref: input.branch,
          head_sha: commitSha,
        },
        changed_files: input.changedFiles,
        commands_run: [{ command: "fake implementation", exit_code: 0 }],
        self_check_summary: "fake implementation verified",
        evidence: [],
        workspace_evidence: {
          path_checked: input.runtimeContext.worktree_path ?? `agent-owned://${input.issue.id}`,
          expected_branch: input.branch,
          observed_branch: input.branch,
          expected_head_sha: commitSha,
          observed_head_sha: commitSha,
          matches_expected: true,
          base_source: `origin/${input.runtimeContext.base_branch ?? "main"}`,
          base_commit: "fake-base-commit",
        },
      },
    };
  }

  async verifyPullRequest(input: VerifyPullRequestInput): Promise<Record<string, unknown>> {
    this.metrics.domain_driver_dispatches += 1;
    return {
      schema_version: "1.0",
      artifact_kind: "verification_result",
      issue_number: input.issue.number,
      role: input.role.name,
      status: "pass",
      observed_at: new Date().toISOString(),
      summary: "verification passed",
      retryable: false,
      review: {
        requirements_passed: true,
        code_review_passed: true,
      },
      functional_review: {
        required: false,
        status: "pass",
      },
      browser_evidence: {
        required: false,
        ran: false,
      },
      workspace_evidence: {
        path_checked: input.runtimeContext.worktree_path ?? `agent-owned://${input.issue.id}`,
        expected_branch: String(input.runtimeContext.branch ?? `northstar/${input.issue.number}`),
        observed_branch: String(input.runtimeContext.branch ?? `northstar/${input.issue.number}`),
        expected_head_sha: input.pullRequest.commitSha,
        observed_head_sha: input.pullRequest.commitSha,
        matches_expected: true,
      },
      release_recommendation: "ready_for_release",
    };
  }

  async releaseVerifiedItem(input: ReleaseVerifiedItemInput): Promise<ReleaseResult> {
    this.metrics.domain_driver_dispatches += 1;
    const prNumber = Number(input.releaseMetadata?.prNumber ?? 1);
    const mergeSha = `merge-${prNumber}`;
    const issueWorktreePath = input.runtimeContext.worktree_path;
    const relativeWorktreePath = typeof issueWorktreePath === "string" && issueWorktreePath.length > 0
      ? issueWorktreePath
      : `.northstar/runtime/worktrees/issue-${input.issue.number}`;
    return {
      confirmed: true,
      mergeSha,
      releaseArtifact: {
        schema_version: "1.0",
        artifact_kind: "release_result",
        issue_number: input.issue.number,
        role: input.role.name,
        status: "completed",
        observed_at: new Date().toISOString(),
        summary: "release completed",
        retryable: false,
        release: {
          confirmed: true,
          merge_commit: mergeSha,
          local_sync: {
            base_branch: String(input.runtimeContext.base_branch ?? "main"),
            synced: true,
            local_head: mergeSha,
            remote_head: mergeSha,
            matches_remote: true,
          },
          repo_root_sync: {
            status: "skipped",
            reason: "repo_root_dirty",
          },
          worktree_cleanup: {
            path: relativeWorktreePath,
            removed: true,
            path_exists_after: false,
            git_worktree_list_contains_path_after: false,
          },
        },
        issue_update: {
          comment_summary: `Released via PR #${prNumber}.`,
        },
        evidence: [],
      },
    };
  }
}
