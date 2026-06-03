import { commandSpec, type CommandSpec } from "../adapters/platform/process.ts";
import {
  buildSoftwareDevAgentPrompt,
  buildSoftwareDevAgentTask,
  parseSoftwareDevAgentResult,
  type SoftwareDevAgentTaskInput,
} from "./software-dev-contract.ts";
import type { HostCapabilityReport } from "../adapters/host/capabilities.ts";
import { ArtifactValidationError, validateArtifactPayload } from "../runtime/artifacts.ts";
import { redactSecrets } from "../runtime/redaction.ts";
import type { HostAdapter, HostChildRunResult, StartBackgroundChildRequest, StartRootSessionRequest } from "../types/host.ts";
import type { RoleDefinition } from "../types/workflow.ts";
import type {
  DomainDriver,
  DomainDriverContext,
  FinalizeWorkerArtifactInput,
  PullRequestResult,
  RecoverDispatchBlockInput,
  RecoverVerifierArtifactInput,
  RefreshCompletedBaseInput,
  ReleaseResult,
  ReleaseSyncWorktreeResult,
  ReleaseVerifiedItemInput,
  StagePreparation,
  ExternalCompletionResult,
} from "./domain-driver.ts";

export interface SoftwareDevMetrics {
  software_dev_branch_reuse_cases: number;
  software_dev_retryable_effect_failures: number;
  software_dev_malformed_artifacts_rejected: number;
  software_dev_completed_reversals: number;
  software_dev_driver_live_completed: number;
  software_dev_driver_secret_leaks: number;
  software_dev_driver_shell_fallbacks: number;
  merge_conflicts_detected: number;
  merge_conflict_recovery_attempts: number;
  merge_conflict_recovered_prs_merged: number;
  merge_conflict_terminal_failures: number;
  resume_duplicate_prs_created: number;
  maxRecoveryAttempts?: number;
}

export interface SoftwareDevWorker {
  runImplementation(input: SoftwareDevWorkerInput): Promise<SoftwareDevWorkerResult>;
  runVerification(input: SoftwareDevVerificationInput): Promise<SoftwareDevWorkerResult>;
  runRelease(input: SoftwareDevReleaseInput): Promise<SoftwareDevWorkerResult>;
  dispose?(): Promise<void>;
}

export interface SoftwareDevWorkerRoleContext {
  role_name?: string;
  role?: RoleDefinition;
  timeout_ms?: number;
}

export interface SoftwareDevWorkerInput extends SoftwareDevWorkerRoleContext {
  issue_number: number;
  issue_url: string;
  repo: string;
  branch: string;
  worktree_path?: string;
  fixture_path: string;
  fixture_content: string;
  prompt: string;
  task_json?: SoftwareDevAgentTaskInput["task_json"];
  expected_artifact_kind?: SoftwareDevAgentTaskInput["expected_artifact_kind"];
}

export interface SoftwareDevVerificationInput extends SoftwareDevWorkerRoleContext {
  pr_number: number;
  pr_url: string;
  expected_fixture_path: string;
  worktree_path?: string;
  prompt: string;
  task_json?: SoftwareDevAgentTaskInput["task_json"];
  expected_artifact_kind?: SoftwareDevAgentTaskInput["expected_artifact_kind"];
}

export interface SoftwareDevReleaseInput extends SoftwareDevWorkerRoleContext {
  prompt: string;
  worktree_path?: string;
  task_json?: SoftwareDevAgentTaskInput["task_json"];
  expected_artifact_kind?: SoftwareDevAgentTaskInput["expected_artifact_kind"];
}

export interface SoftwareDevWorkerResult {
  root_session_id: string;
  child_run_id: string;
  session_id?: string;
  final_response: string;
  shell_fallbacks: 0;
  capability_report?: HostCapabilityReport;
}

export type VerifierArtifactErrorWithPullRequest = Error & { pullRequest?: PullRequestResult };

export interface SoftwareDevGitHubGateway {
  createFixtureBranch(input: {
    branch: string;
    base: string;
    path: string;
    content: string;
    message: string;
  }): Promise<{ branch: string; commit_sha: string }>;
  readBranchCommit(input: { branch: string }): Promise<{ branch: string; commit_sha: string }>;
  createPullRequest(input: {
    title: string;
    head: string;
    base: string;
    body: string;
  }): Promise<{ number: number; html_url: string }>;
  createOrReusePullRequest?(input: {
    title: string;
    head: string;
    base: string;
    body: string;
  }): Promise<{ number: number; html_url: string; reused?: boolean }>;
  mergePullRequest(input: { number: number; commit_title: string }): Promise<{ merged: boolean; sha: string }>;
  closeIssue(issueNumber: number): Promise<void>;
  findMergedPullRequestForIssue?(input: {
    issueNumber: number;
    branch: string;
    base: string;
  }): Promise<{
    number: number;
    html_url: string;
    merge_commit_sha?: string;
    head_sha?: string;
  } | undefined>;
}

export interface SoftwareDevWorktree {
  prepareIssueWorktree(input: { issueNumber: number; slug: string }): Promise<{ path: string; branch: string; baseCommit?: string }>;
  commitAndPush(input: { worktreePath: string; branch: string; message: string }): Promise<void | { commit_sha?: string; commitSha?: string }>;
  syncBaseBranch?(): Promise<{ path: string; commitSha: string }>;
}

export class SoftwareDevRetryableError extends Error {
  readonly code = "SOFTWARE_DEV_RETRYABLE_EFFECT_FAILURE";
  readonly cause?: unknown;

  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = "SoftwareDevRetryableError";
    this.cause = cause;
  }
}

export class SoftwareDevOperatorActionError extends Error {
  readonly code = "SOFTWARE_DEV_OPERATOR_ACTION_REQUIRED";
  readonly cause?: unknown;

  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = "SoftwareDevOperatorActionError";
    this.cause = cause;
  }
}

export class QueuedHostSessionBridge implements HostAdapter {
  private readonly queue: Array<{
    rootSessionId: string;
    childRunId: string;
    sessionId: string;
    capabilityReport?: HostCapabilityReport;
  }> = [];
  private pending: {
    rootSessionId: string;
    childRunId: string;
    sessionId: string;
    capabilityReport?: HostCapabilityReport;
  } | undefined;
  private generated = 0;
  private readonly knownRoots = new Set<string>();
  private readonly knownChildren = new Set<string>();

  enqueue(run: {
    rootSessionId: string;
    childRunId: string;
    sessionId: string;
    capabilityReport?: HostCapabilityReport;
  }): void {
    this.queue.push(run);
  }

  startRootSession(_request: StartRootSessionRequest): { root_session_id: string } {
    this.pending = this.queue.shift();
    if (!this.pending) {
      this.generated += 1;
      const rootSessionId = `planned-root-${this.generated}`;
      this.pending = {
        rootSessionId,
        childRunId: `${rootSessionId}:child`,
        sessionId: rootSessionId,
      };
    }
    this.knownRoots.add(this.pending.rootSessionId);
    return { root_session_id: this.pending.rootSessionId };
  }

  startBackgroundChild(request: StartBackgroundChildRequest): HostChildRunResult {
    if (!this.pending) throw new Error("Live host root session was not started before child dispatch");
    const run = this.pending;
    this.pending = undefined;
    this.knownRoots.add(request.root_session_id);
    this.knownChildren.add(run.childRunId);
    return {
      child_run_id: run.childRunId,
      root_session_id: request.root_session_id,
      session_id: run.sessionId,
      status: "running",
      agent: request.role.agent,
      load_skills: request.role.load_skills,
      capability_report: run.capabilityReport,
    };
  }

  recordHeartbeat(): { status: "recorded" } {
    return { status: "recorded" };
  }

  readRootStatus(root_session_id: string): { status: "live" | "missing" } {
    return { status: this.knownRoots.has(root_session_id) ? "live" : "missing" };
  }

  readChildStatus(child_run_id: string): { status: string } {
    return { status: this.knownChildren.has(child_run_id) ? "running" : "missing" };
  }

  resumeHint(): string {
    return "live-sdk-session";
  }

  capabilities(): string[] {
    return ["sdk", "root-session", "background-child", "heartbeat"];
  }
}

export class SoftwareDevDomainDriver implements DomainDriver {
  private readonly repo: string;
  private readonly kind: string;
  private readonly runId: string;
  private readonly github: SoftwareDevGitHubGateway;
  private readonly worker: SoftwareDevWorker;
  private readonly host: QueuedHostSessionBridge;
  private readonly metrics: SoftwareDevMetrics;
  private readonly baseBranch: string;
  private readonly worktree: SoftwareDevWorktree | undefined;
  private branch = "";
  private fixturePath = "";
  private fixtureContent = "";
  private worktreePath = "";
  private prNumber = 0;

  constructor(input: {
    repo: string;
    kind: string;
    runId: string;
    github: SoftwareDevGitHubGateway;
    worker: SoftwareDevWorker;
    host: QueuedHostSessionBridge;
    metrics: SoftwareDevMetrics;
    baseBranch?: string;
    worktree?: SoftwareDevWorktree;
  }) {
    this.repo = input.repo;
    this.kind = input.kind;
    this.runId = input.runId;
    this.github = input.github;
    this.worker = input.worker;
    this.host = input.host;
    this.metrics = input.metrics;
    initializeMergeConflictMetrics(this.metrics);
    this.baseBranch = input.baseBranch ?? "main";
    this.worktree = input.worktree;
  }

  async prepareStage(input: DomainDriverContext): Promise<StagePreparation> {
    if (input.role.name === "implementation_agent") {
      this.fixturePath = "";
      this.fixtureContent = "";
      this.branch = "";
      this.worktreePath = `agent-owned://${this.kind}/${this.runId}/issue-${input.issue.number}`;
      return { worktreePath: this.worktreePath, branch: "" };
    }

    this.fixturePath = `northstar-production-live/${this.runId}/issue-${input.issue.number}.json`;
    this.fixtureContent = JSON.stringify({
      run_id: this.runId,
      issue_number: input.issue.number,
      host: this.kind,
      production_orchestrator: true,
    }, null, 2);
    const worktree = this.worktree
      ? await this.worktree.prepareIssueWorktree({ issueNumber: input.issue.number, slug: input.issue.title })
      : { path: `live://${this.kind}/${this.runId}`, branch: `${this.runId}-issue-${input.issue.number}` };
    this.branch = worktree.branch;
    this.worktreePath = worktree.path;
    return { worktreePath: this.worktreePath, branch: this.branch };
  }

  async finalizeWorkerArtifact(input: FinalizeWorkerArtifactInput): Promise<PullRequestResult> {
    const implementationArtifact = await this.runImplementationWorker(input);

    if (isImplementationResultArtifact(implementationArtifact)) {
      const prResult = prFromImplementationArtifact(implementationArtifact);
      this.prNumber = prResult.prNumber;
      const verifierArtifact = await this.runAndValidateVerification(input, prResult);
      return {
        ...prResult,
        workerArtifact: implementationArtifact,
        verifierArtifact,
      };
    }

    const branch = this.worktree ? await this.commitPreparedWorktree(input) : await this.ensureFixtureBranch(input);
    const workerArtifact = {
      ...implementationArtifact,
      branch: branch.branch,
      commit_sha: branch.commit_sha || implementationArtifact.commit_sha,
    };
    validateArtifactPayload(workerArtifact);
    validateArtifactBinding(workerArtifact, this.metrics, {
      issueNumber: input.issue.number,
      baseBranch: this.baseBranch,
      branch: branch.branch,
    });
    const pullRequestInput = {
      title: `${this.runId} issue ${input.issue.number}`,
      head: branch.branch,
      base: this.baseBranch,
      body: `Production live E2E PR for ${input.issue.sourceUrl}`,
    };
    const pr = await retryable("create pull request", this.metrics, () => this.github.createOrReusePullRequest
      ? this.github.createOrReusePullRequest(pullRequestInput)
      : this.github.createPullRequest(pullRequestInput));
    this.prNumber = pr.number;

    const prompt = buildSoftwareDevPrompt({
      context: { ...input, stage: { name: "verification" } },
      worktreePath: (this.worktreePath || (input.runtimeContext.worktree_path as string | undefined)) ?? `live://${this.kind}/${this.runId}`,
      branch: branch.branch,
      expectedArtifactFields: ["schema_version", "artifact_kind", "issue_number", "role", "status", "pr_number", "evidence", "browser_evidence"],
      artifactMetadata: { prNumber: pr.number, baseBranch: this.baseBranch },
    });
    const prResult = {
      prNumber: pr.number,
      prUrl: pr.html_url,
      branch: branch.branch,
      commitSha: branch.commit_sha,
    };
    const verifierArtifact = await this.runAndValidateVerification(input, prResult, prompt);

    return {
      ...prResult,
      workerArtifact,
      verifierArtifact,
    };
  }

  async recoverVerifierArtifact(input: RecoverVerifierArtifactInput): Promise<PullRequestResult> {
    const worktreePath = (this.worktreePath || (input.runtimeContext.worktree_path as string | undefined)) ?? `live://${this.kind}/${this.runId}`;
    const prompt = [
      buildSoftwareDevPrompt({
        context: input,
        worktreePath,
        branch: input.pullRequest.branch,
        expectedArtifactFields: ["schema_version", "artifact_kind", "issue_number", "role", "status", "pr_number", "evidence", "browser_evidence", "recovery"],
        artifactMetadata: {
          prNumber: input.pullRequest.prNumber,
          prUrl: input.pullRequest.prUrl,
          branch: input.pullRequest.branch,
          commitSha: input.pullRequest.commitSha,
          baseBranch: this.baseBranch,
        },
      }),
      "",
      "Recovery context:",
      "- Re-validate the existing pull request and worktree evidence.",
      "- Do not create a new pull request.",
      "- Return a structured verifier evidence artifact.",
    ].join("\n");
    await this.runAndValidateVerification(input, input.pullRequest, prompt);
    return input.pullRequest;
  }

  async recoverDispatchBlock(input: RecoverDispatchBlockInput): Promise<{ recovered: boolean; note?: string } | undefined> {
    if (!this.worktree) return undefined;
    if (input.blocker !== "sync_worktree") return undefined;
    const code = input.blockedErrorCode;
    if (code && !code.startsWith("SYNC_WORKTREE_") && code !== "WORKTREE_BASE_SYNC_FAILED") {
      return { recovered: false, note: `unsupported blocked error code: ${code}` };
    }
    await this.worktree.recoverSyncBaseBranch({ blockedErrorCode: code });
    return { recovered: true };
  }

  private async runImplementationWorker(input: DomainDriverContext): Promise<Record<string, unknown>> {
    const task = buildSoftwareDevAgentTask({
      taskKind: "implementation",
      runId: this.runId,
      issueId: input.issue.id,
      stage: input.stage.name,
      attempt: numericRuntimeAttempt(input.runtimeContext),
      repo: repoTaskMetadata(this.repo, this.baseBranch),
      issue: issueTaskMetadata(input),
      expectedArtifactKind: "implementation_result",
    });
    const prompt = buildSoftwareDevAgentPrompt(task);
    const implementation = await this.worker.runImplementation({
      ...softwareDevWorkerRoleContext(input.role),
      issue_number: input.issue.number,
      issue_url: input.issue.sourceUrl,
      repo: this.repo,
      branch: this.branch,
      worktree_path: this.worktreePath,
      fixture_path: this.fixturePath,
      fixture_content: this.fixtureContent,
      prompt,
      task_json: task,
      expected_artifact_kind: "implementation_result",
    });
    validateWorkerOutput(this.kind, "implementation", implementation.final_response, this.metrics);
    const artifact = parseImplementationArtifact(implementation.final_response, this.metrics, {
      issueNumber: input.issue.number,
      roleName: input.role.name,
      baseBranch: this.baseBranch,
    });
    this.metrics.software_dev_driver_shell_fallbacks += implementation.shell_fallbacks;
    this.host.enqueue({
      rootSessionId: implementation.root_session_id,
      childRunId: implementation.child_run_id,
      sessionId: implementation.session_id ?? implementation.child_run_id,
      capabilityReport: implementation.capability_report,
    });
    return artifact;
  }

  private async commitPreparedWorktree(input: FinalizeWorkerArtifactInput): Promise<{ branch: string; commit_sha: string }> {
    const branch = this.branch || input.branch;
    const worktreePath = this.worktreePath || input.runtimeContext.worktree_path as string | undefined;
    if (!worktreePath) {
      throw new SoftwareDevRetryableError("Cannot commit software-dev worktree without worktree path");
    }
    try {
      const result = await this.worktree!.commitAndPush({
        worktreePath,
        branch,
        message: `northstar issue ${input.issue.number}: ${input.issue.title}`,
      });
      const commitSha = typeof result === "object" && result
        ? result.commit_sha ?? result.commitSha ?? ""
        : "";
      return { branch, commit_sha: commitSha };
    } catch (error) {
      this.metrics.software_dev_retryable_effect_failures += 1;
      throw new SoftwareDevRetryableError(`Failed to commit and push worktree: ${retryableCauseSummary(error)}`, error);
    }
  }
  async releaseVerifiedItem(input: ReleaseVerifiedItemInput): Promise<ReleaseResult> {
    const supportsAgentOwnedRelease = input.role.name === "release_agent" && typeof this.worker.runRelease === "function";
    if (supportsAgentOwnedRelease) {
      const task = buildSoftwareDevAgentTask({
        taskKind: "release",
        runId: this.runId,
        issueId: input.issue.id,
        stage: input.stage.name,
        attempt: numericRuntimeAttempt(input.runtimeContext),
        repo: repoTaskMetadata(this.repo, this.baseBranch),
        issue: issueTaskMetadata(input),
        expectedArtifactKind: "release_result",
      });
      const prompt = buildSoftwareDevAgentPrompt(task);
      const release = await this.worker.runRelease({
        ...softwareDevWorkerRoleContext(input.role),
        prompt,
        worktree_path: this.worktreePath,
        task_json: task,
        expected_artifact_kind: "release_result",
      });
      validateWorkerOutput(this.kind, "release", release.final_response, this.metrics);
      const artifact = parseReleaseArtifact(release.final_response, {
        issueNumber: input.issue.number,
        roleName: input.role.name,
      });
      this.metrics.software_dev_driver_shell_fallbacks += release.shell_fallbacks;
      this.host.enqueue({
        rootSessionId: release.root_session_id,
        childRunId: release.child_run_id,
        sessionId: release.session_id ?? release.child_run_id,
        capabilityReport: release.capability_report,
      });
      const releasePayload = objectRecord(artifact.release, "release");
      const issueUpdate = objectRecord(artifact.issue_update, "issue_update");
      return {
        confirmed: releasePayload.confirmed === true,
        mergeSha: stringFieldRequired(releasePayload.merge_commit, "release.merge_commit"),
        releaseArtifact: artifact,
        issueUpdate,
      };
    }

    return await this.releaseViaLegacyMergeFlow(input);
  }

  private async releaseViaLegacyMergeFlow(input: ReleaseVerifiedItemInput): Promise<ReleaseResult> {
    const prNumber = Number(input.releaseMetadata?.prNumber ?? this.prNumber);
    if (!Number.isInteger(prNumber) || prNumber <= 0) {
      throw new SoftwareDevRetryableError("Cannot release software-dev item without PR metadata");
    }

    const maxRecoveryAttempts = this.metrics.maxRecoveryAttempts ?? 2;
    let recoveryAttempts = 0;
    let latestPullRequest = pullRequestResultFromReleaseMetadata(input.releaseMetadata, prNumber);
    for (;;) {
      let merge: { merged: boolean; sha: string };
      try {
        merge = await this.github.mergePullRequest({
          number: prNumber,
          commit_title: `${this.runId} production live merge`,
        });
      } catch (error) {
        if (!isMergeConflictError(error)) {
          this.metrics.software_dev_retryable_effect_failures += 1;
          throw new SoftwareDevRetryableError("Failed to merge pull request", error);
        }
        incrementMetric(this.metrics, "merge_conflicts_detected");
        if (recoveryAttempts >= maxRecoveryAttempts) {
          incrementMetric(this.metrics, "merge_conflict_terminal_failures");
          throw new SoftwareDevOperatorActionError(
            `merge conflict recovery cap exceeded for PR ${prNumber}; operator action required to quarantine or manually recover`,
            error,
          );
        }
        recoveryAttempts += 1;
        incrementMetric(this.metrics, "merge_conflict_recovery_attempts");
        latestPullRequest = await this.recoverMergeConflict(input, prNumber, error, recoveryAttempts, maxRecoveryAttempts);
        continue;
      }

      if (merge.merged) {
        await retryable("close issue", this.metrics, () => this.github.closeIssue(input.issue.number));
        const syncWorktree = await this.syncBaseWorktreeAfterMerge(merge.sha);
        this.metrics.software_dev_driver_live_completed += 1;
        if (recoveryAttempts > 0) incrementMetric(this.metrics, "merge_conflict_recovered_prs_merged");
        return {
          confirmed: merge.merged,
          mergeSha: merge.sha,
          syncWorktree,
          ...latestPullRequest,
        };
      }
      return {
        confirmed: merge.merged,
        mergeSha: merge.sha,
        ...latestPullRequest,
      };
    }
  }

  async refreshCompletedBase(input: RefreshCompletedBaseInput): Promise<ReleaseSyncWorktreeResult> {
    return await this.syncBaseWorktreeAfterMerge(input.mergeSha);
  }

  private async syncBaseWorktreeAfterMerge(expectedCommit: string): Promise<ReleaseSyncWorktreeResult> {
    if (!this.worktree?.syncBaseBranch) return { status: "skipped", expectedCommit };
    try {
      const synced = await this.worktree.syncBaseBranch();
      if (synced.commitSha !== expectedCommit) {
        this.metrics.software_dev_retryable_effect_failures += 1;
        return {
          status: "failed",
          path: synced.path,
          headCommit: synced.commitSha,
          expectedCommit,
          code: "SYNC_WORKTREE_HEAD_MISMATCH",
          lastError: `sync worktree HEAD ${synced.commitSha} does not match merged main ${expectedCommit}`,
          retryable: true,
        };
      }
      return {
        status: "synced",
        path: synced.path,
        headCommit: synced.commitSha,
        expectedCommit,
      };
    } catch (error) {
      this.metrics.software_dev_retryable_effect_failures += 1;
      return {
        status: "failed",
        expectedCommit,
        code: errorCode(error) ?? "SYNC_WORKTREE_REFRESH_FAILED",
        lastError: retryableCauseSummary(error),
        retryable: true,
      };
    }
  }
  async reconcileExternalCompletion(_input: DomainDriverContext): Promise<ExternalCompletionResult | undefined> {
    return undefined;
  }

  private async recoverMergeConflict(
    input: ReleaseVerifiedItemInput,
    prNumber: number,
    cause: unknown,
    recoveryAttempt: number,
    maxRecoveryAttempts: number,
  ): Promise<PullRequestResult> {
    const branch = this.branch || String(input.releaseMetadata?.branch ?? "");
    const worktreePath = (this.worktreePath || (input.runtimeContext.worktree_path as string | undefined)) ?? `live://${this.kind}/${this.runId}`;
    const prompt = [
      buildSoftwareDevPrompt({
        context: { ...input, stage: { name: "implementation" } },
        worktreePath,
        branch,
        expectedArtifactFields: ["branch", "commit_sha", "changed_files", "merge_conflict_recovery"],
        artifactMetadata: {
          baseBranch: this.baseBranch,
          prNumber,
          recoveryReason: retryableCauseSummary(cause),
          recoveryAttempt,
          maxRecoveryAttempts,
        },
      }),
      "",
      "Recovery context:",
      "- Previous PR had merge conflict.",
      "- Rebase or update the existing issue branch against the latest base branch.",
      "- Preserve the source issue acceptance criteria.",
      "- Do not create a second PR.",
    ].join("\n");
    const implementation = await this.worker.runImplementation({
      ...softwareDevWorkerRoleContext(input.role),
      issue_number: input.issue.number,
      issue_url: input.issue.sourceUrl,
      repo: this.repo,
      branch,
      worktree_path: worktreePath,
      fixture_path: this.fixturePath,
      fixture_content: this.fixtureContent,
      prompt,
    });
    validateWorkerOutput(this.kind, "implementation", implementation.final_response, this.metrics);
    const artifact = parseCanonicalArtifact(implementation.final_response, this.metrics, {
      role: "implementation",
      expectedKind: "worker_result",
    });
    validateArtifactBinding(artifact, this.metrics, {
      issueNumber: input.issue.number,
      baseBranch: this.baseBranch,
    });
    this.metrics.software_dev_driver_shell_fallbacks += implementation.shell_fallbacks;
    this.host.enqueue({
      rootSessionId: implementation.root_session_id,
      childRunId: implementation.child_run_id,
      sessionId: implementation.session_id ?? implementation.child_run_id,
      capabilityReport: implementation.capability_report,
    });

    const committed = this.worktree
      ? await this.commitPreparedWorktree({ ...input, branch, changedFiles: [] })
      : await this.ensureFixtureBranch({ ...input, branch, changedFiles: [] });
    const prUrl = String(input.releaseMetadata?.prUrl ?? `https://github.com/${this.repo}/pull/${prNumber}`);
    const verificationPrompt = buildSoftwareDevPrompt({
      context: { ...input, stage: { name: "verification" } },
      worktreePath,
      branch: committed.branch,
      expectedArtifactFields: ["schema_version", "artifact_kind", "issue_number", "role", "status", "pr_number", "evidence", "browser_evidence", "merge_conflict_recovery"],
      artifactMetadata: {
        prNumber,
        baseBranch: this.baseBranch,
        recoveryReason: retryableCauseSummary(cause),
        recoveryAttempt,
        maxRecoveryAttempts,
      },
    });
    await this.runAndValidateVerification(input, {
      prNumber,
      prUrl,
      branch: committed.branch,
      commitSha: committed.commit_sha,
    }, verificationPrompt);
    return {
      prNumber,
      prUrl,
      branch: committed.branch,
      commitSha: committed.commit_sha,
    };
  }

  private async runAndValidateVerification(
    input: DomainDriverContext,
    pullRequest: PullRequestResult,
    promptOverride?: string,
  ): Promise<Record<string, unknown>> {
    const task = buildSoftwareDevAgentTask({
      taskKind: "verification",
      runId: this.runId,
      issueId: input.issue.id,
      stage: "verification",
      attempt: numericRuntimeAttempt(input.runtimeContext),
      repo: repoTaskMetadata(this.repo, this.baseBranch),
      issue: issueTaskMetadata(input),
      expectedArtifactKind: "verification_result",
    });
    const prompt = promptOverride ?? buildSoftwareDevAgentPrompt(task);
    const verification = await this.worker.runVerification({
      ...softwareDevWorkerRoleContext(input.role),
      pr_number: pullRequest.prNumber,
      pr_url: pullRequest.prUrl,
      expected_fixture_path: this.fixturePath,
      worktree_path: this.worktreePath,
      prompt,
      task_json: task,
      expected_artifact_kind: "verification_result",
    });
    try {
      validateWorkerOutput(this.kind, "verification", verification.final_response, this.metrics);
      const artifact = parseVerificationArtifact(verification.final_response, this.metrics, {
        issueNumber: input.issue.number,
        roleName: input.role.name,
        prNumber: pullRequest.prNumber,
        baseBranch: this.baseBranch,
      });
      validateVerifierArtifactIfBrowserRequired(input, artifact, this.metrics);
      this.metrics.software_dev_driver_shell_fallbacks += verification.shell_fallbacks;
      this.host.enqueue({
        rootSessionId: verification.root_session_id,
        childRunId: verification.child_run_id,
        sessionId: verification.session_id ?? verification.child_run_id,
        capabilityReport: verification.capability_report,
      });
      return artifact;
    } catch (error) {
      throw attachPullRequestToError(error, pullRequest);
    }
  }

  private async ensureFixtureBranch(input: FinalizeWorkerArtifactInput): Promise<{ branch: string; commit_sha: string }> {
    const branch = this.branch || input.branch;
    try {
      return await this.github.createFixtureBranch({
        branch,
        base: this.baseBranch,
        path: this.fixturePath,
        content: this.fixtureContent,
        message: `${this.runId} production live fixture`,
      });
    } catch (error) {
      if (error instanceof Error && /Reference already exists/i.test(error.message)) {
        this.metrics.software_dev_branch_reuse_cases += 1;
        return await retryable("read existing branch", this.metrics, () => this.github.readBranchCommit({ branch }));
      }
      this.metrics.software_dev_retryable_effect_failures += 1;
      throw new SoftwareDevRetryableError("Failed to create fixture branch", error);
    }
  }
}

export function buildSoftwareDevPrompt(input: {
  context: DomainDriverContext;
  worktreePath: string;
  branch: string;
  expectedArtifactFields: string[];
  artifactMetadata?: {
    prNumber?: number;
    prUrl?: string;
    branch?: string;
    commitSha?: string;
    baseBranch?: string;
    mergeSha?: string;
    recoveryReason?: string;
    recoveryAttempt?: number;
    maxRecoveryAttempts?: number;
  };
}): string {
  const template = typeof input.context.role.definition.prompt_template === "string"
    ? input.context.role.definition.prompt_template
    : [
      "Issue title: {{issue_title}}",
      "Issue body: {{issue_body}}",
      "Stage: {{stage_name}}",
      "Role: {{role_name}}",
      "Worktree path: {{worktree_path}}",
      "Branch: {{branch}}",
      "Expected artifact fields: {{expected_artifact_fields}}",
    ].join("\n");

  const expectedArtifactFields = canonicalArtifactFields(input.expectedArtifactFields);
  const retryContext = retryContextInstructions(input);
  const rendered = template
    .replaceAll("{{issue_title}}", input.context.issue.title)
    .replaceAll("{{issue_body}}", input.context.issue.body)
    .replaceAll("{{stage_name}}", input.context.stage.name)
    .replaceAll("{{role_name}}", input.context.role.name)
    .replaceAll("{{worktree_path}}", input.worktreePath)
    .replaceAll("{{branch}}", input.branch)
    .replaceAll("{{expected_artifact_fields}}", expectedArtifactFields.join(", "));
  return [
    rendered,
    "",
    ...retryContext,
    ...(retryContext.length > 0 ? [""] : []),
    ...artifactContractInstructions(input.expectedArtifactFields, input),
    "",
    "Production execution constraints:",
    "- Do not leave long-running foreground commands running. Do not run `npm run dev` as a foreground command.",
    "- Use build, unit, coverage, or Playwright commands that terminate.",
    "- If a dev server is required for browser tests, rely on the Playwright webServer config or start and stop it within the same command.",
    "- Do not merge pull requests from this worker stage.",
    "- Do not close GitHub issues from this worker stage.",
    "- Do not change GitHub Project terminal fields from this worker stage.",
    "- Only Northstar's release stage may merge PRs or close issues. Treat acceptance criteria mentioning merged PRs or closed issues as release-stage responsibilities.",
    "- Before final response, stop any server process you started and summarize the terminating verification commands you ran.",
  ].join("\n");
}

function prFromImplementationArtifact(payload: Record<string, unknown>): PullRequestResult {
  const pr = objectRecord(payload.pr, "pr");
  return {
    prNumber: numberFieldRequired(pr.number, "pr.number"),
    prUrl: stringFieldRequired(pr.url, "pr.url"),
    branch: typeof pr.head_ref === "string" ? pr.head_ref : "",
    commitSha: typeof pr.head_sha === "string" ? pr.head_sha : "",
  };
}

function isImplementationResultArtifact(payload: Record<string, unknown>): boolean {
  const pr = payload.pr;
  return typeof pr === "object" && pr !== null && !Array.isArray(pr);
}

function objectRecord(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${path} must be an object`);
  }
  return value as Record<string, unknown>;
}

function numberFieldRequired(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    throw new Error(`${path} must be a positive integer`);
  }
  return value;
}

function stringFieldRequired(value: unknown, path: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`${path} must be a non-empty string`);
  }
  return value;
}

function numericRuntimeAttempt(runtimeContext: Record<string, unknown>): number {
  const exception = runtimeContext.exception;
  if (typeof exception === "object" && exception !== null && !Array.isArray(exception)) {
    const attempt = (exception as Record<string, unknown>).attempt_count;
    if (typeof attempt === "number" && Number.isFinite(attempt) && attempt >= 1) {
      return attempt;
    }
  }
  return 1;
}

function repoTaskMetadata(repo: string, baseBranch: string) {
  return {
    provider: "github" as const,
    name: repo,
    url: `https://github.com/${repo}`,
    base_branch: baseBranch,
  };
}

function issueTaskMetadata(input: DomainDriverContext) {
  return {
    number: input.issue.number,
    title: input.issue.title,
    body: input.issue.body,
    url: input.issue.sourceUrl,
  };
}

function softwareDevWorkerRoleContext(role: DomainDriverContext["role"]): SoftwareDevWorkerRoleContext {
  return {
    role_name: role.name,
    role: role.definition,
    timeout_ms: role.definition.timeout_seconds * 1000,
  };
}

function canonicalArtifactFields(expectedArtifactFields: string[]): string[] {
  if (expectedArtifactFields.includes("browser_evidence")) {
    return [
      "schema_version",
      "artifact_kind",
      "issue_number",
      "role",
      "status",
      "observed_at",
      "summary",
      "retryable",
      "pr_number",
      "base_branch",
      "gate_results",
      "verifier",
      "browser_required",
      "browser_evidence",
    ];
  }
  if (expectedArtifactFields.includes("changed_files")) {
    return [
      "schema_version",
      "artifact_kind",
      "issue_number",
      "role",
      "status",
      "observed_at",
      "summary",
      "retryable",
      "branch",
      "base_branch",
      "commit_sha",
      "changed_files",
      "commands_run",
      "test_summary",
      "self_check_summary",
    ];
  }
  if (expectedArtifactFields.includes("merge_status") || expectedArtifactFields.includes("merged_sha")) {
    return [
      "schema_version",
      "artifact_kind",
      "issue_number",
      "role",
      "status",
      "observed_at",
      "summary",
      "retryable",
      "pr_number",
      "merge_status",
      "merged_sha",
    ];
  }
  return expectedArtifactFields;
}

function retryContextInstructions(input: {
  context: DomainDriverContext;
  artifactMetadata?: {
    prNumber?: number;
    prUrl?: string;
    branch?: string;
    commitSha?: string;
    recoveryReason?: string;
    recoveryAttempt?: number;
    maxRecoveryAttempts?: number;
  };
}): string[] {
  const lines: string[] = [];
  const recoveryReason = sanitizedString(input.artifactMetadata?.recoveryReason);
  if (recoveryReason) lines.push(`- Recovery reason: ${recoveryReason}`);

  const lastError = sanitizedString(input.context.runtimeContext.last_error);
  if (lastError) lines.push(`- Previous failure: ${lastError}`);

  const retryCount = numericRuntimeValue(input.context.runtimeContext.retry_count);
  if (retryCount !== undefined) lines.push(`- Retry count: ${retryCount}`);

  if (
    input.artifactMetadata?.recoveryAttempt !== undefined
    && input.artifactMetadata?.maxRecoveryAttempts !== undefined
  ) {
    lines.push(`- Recovery attempt: ${input.artifactMetadata.recoveryAttempt} of ${input.artifactMetadata.maxRecoveryAttempts}`);
  }

  const blockedBy = blockedBySummary(input.context.runtimeContext.blocked_by);
  if (blockedBy) lines.push(`- Blocked by: ${blockedBy}`);

  const pr = pullRequestPromptContext(input.context.runtimeContext, input.artifactMetadata);
  if (pr) {
    lines.push(`- Existing PR: #${pr.prNumber}${pr.prUrl ? ` ${pr.prUrl}` : ""}`);
    if (pr.branch) lines.push(`- Existing PR branch: ${pr.branch}`);
    if (pr.commitSha) lines.push(`- Existing PR head commit: ${pr.commitSha}`);
  }

  return lines.length > 0 ? ["Retry/recovery context:", ...lines] : [];
}

function sanitizedString(value: unknown): string {
  if (typeof value !== "string") return "";
  return redactSecrets(value).trim();
}

function numericRuntimeValue(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function blockedBySummary(value: unknown): string {
  if (Array.isArray(value)) return value.map(String).filter((item) => item.length > 0).join(", ");
  return sanitizedString(value);
}

function pullRequestPromptContext(
  runtimeContext: DomainDriverContext["runtimeContext"],
  metadata?: {
    prNumber?: number;
    prUrl?: string;
    branch?: string;
    commitSha?: string;
  },
): { prNumber: number; prUrl?: string; branch?: string; commitSha?: string } | undefined {
  const runtimePr = runtimeContext.pr;
  const runtimeRecord = typeof runtimePr === "object" && runtimePr !== null && !Array.isArray(runtimePr)
    ? runtimePr as Record<string, unknown>
    : {};
  const prNumber = metadata?.prNumber ?? numberField(runtimeRecord.prNumber);
  if (!prNumber) return undefined;
  return {
    prNumber,
    prUrl: metadata?.prUrl ?? stringField(runtimeRecord.prUrl),
    branch: metadata?.branch ?? stringField(runtimeRecord.branch),
    commitSha: metadata?.commitSha ?? stringField(runtimeRecord.commitSha ?? runtimeRecord.headCommit),
  };
}

function numberField(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;
}

function stringField(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? redactSecrets(value) : undefined;
}

function artifactContractInstructions(expectedArtifactFields: string[], input: {
  context: DomainDriverContext;
  branch: string;
  artifactMetadata?: {
    prNumber?: number;
    prUrl?: string;
    branch?: string;
    commitSha?: string;
    baseBranch?: string;
    mergeSha?: string;
    recoveryReason?: string;
    recoveryAttempt?: number;
    maxRecoveryAttempts?: number;
  };
}): string[] {
  const issueNumber = input.context.issue.number;
  const baseBranch = input.artifactMetadata?.baseBranch ?? baseBranchFromRuntimeContext(input.context.runtimeContext) ?? "main";
  const prNumber = input.artifactMetadata?.prNumber ?? prNumberFromRuntimeContext(input.context.runtimeContext) ?? 1;
  const mergeSha = input.artifactMetadata?.mergeSha ?? "0000000000000000000000000000000000000000";
  if (expectedArtifactFields.includes("browser_evidence")) {
    return [
      "Final response contract:",
      "- Return exactly one JSON object as the final response.",
      "- Do not wrap the JSON in Markdown fences, prose, links, or file paths.",
      "- Use only the canonical field names and allowed values shown below.",
      "- Set artifact_kind to evidence_packet. Do not use artifact kind aliases.",
      "- Allowed status values: pass, blocked, failed_retryable, failed_terminal.",
      "- For status blocked or failed_retryable, set retryable to true. For pass or failed_terminal, set retryable to false.",
      "- Do not set required numeric fields to null or strings.",
      "- If browser acceptance is required, browser_evidence.ran must be true and browser_evidence.tests_passed must be a positive number.",
      "Canonical verifier artifact JSON example:",
      JSON.stringify({
        schema_version: "1.0",
        artifact_kind: "evidence_packet",
        issue_number: issueNumber,
        role: "pr_verifier",
        status: "pass",
        observed_at: "2026-06-02T00:00:00.000Z",
        summary: "verification passed",
        retryable: false,
        pr_number: prNumber,
        base_branch: baseBranch,
        gate_results: [{ name: "npm test", status: "pass" }],
        verifier: { role: "pr_verifier" },
        browser_required: true,
        browser_evidence: {
          ran: true,
          tests_passed: 1,
          screenshots: ["evidence/browser.png"],
        },
      }, null, 2),
    ];
  }
  if (expectedArtifactFields.includes("changed_files")) {
    return [
      "Final response contract:",
      "- Return exactly one JSON object as the final response.",
      "- Do not wrap the JSON in Markdown fences, prose, links, or file paths.",
      "- Use only the canonical field names and allowed values shown below.",
      "- Set artifact_kind to worker_result. Do not use artifact kind aliases.",
      "- Allowed status values: success, blocked, failed_retryable, failed_terminal.",
      "- For status blocked or failed_retryable, set retryable to true. For success or failed_terminal, set retryable to false.",
      "- Do not set required numeric fields to null or strings.",
      "Canonical implementation artifact JSON example:",
      JSON.stringify({
        schema_version: "1.0",
        artifact_kind: "worker_result",
        issue_number: issueNumber,
        role: "issue_worker",
        status: "success",
        observed_at: "2026-06-02T00:00:00.000Z",
        summary: "implementation complete",
        retryable: false,
        branch: input.branch,
        base_branch: baseBranch,
        commit_sha: "0000000000000000000000000000000000000000",
        changed_files: ["src/example.ts"],
        commands_run: [{ command: "npm test", status: "passed" }],
        test_summary: { passed: true },
        self_check_summary: "implementation verified",
      }, null, 2),
    ];
  }
  if (expectedArtifactFields.includes("merge_status") || expectedArtifactFields.includes("merged_sha")) {
    return [
      "Final response contract:",
      "- Return exactly one JSON object as the final response.",
      "- Do not wrap the JSON in Markdown fences, prose, links, or file paths.",
      "- Use only the canonical field names and allowed values shown below.",
      "- Set artifact_kind to release_result. Do not use artifact kind aliases.",
      "- Allowed status values: success, blocked, failed_retryable, failed_terminal.",
      "- For status blocked or failed_retryable, set retryable to true. For success or failed_terminal, set retryable to false.",
      "- Do not set required numeric fields to null or strings.",
      "- For status success, merge_status must be merged and merged_sha must be the merge commit SHA.",
      "Canonical release artifact JSON example:",
      JSON.stringify({
        schema_version: "1.0",
        artifact_kind: "release_result",
        issue_number: issueNumber,
        role: "release_worker",
        status: "success",
        observed_at: "2026-06-02T00:00:00.000Z",
        summary: "release merged",
        retryable: false,
        pr_number: prNumber,
        merge_status: "merged",
        merged_sha: mergeSha,
      }, null, 2),
    ];
  }
  return [
    "Final response contract:",
    "- Return exactly one JSON object as the final response.",
    "- Do not wrap the JSON in Markdown fences, prose, links, or file paths.",
    `- Required fields: ${expectedArtifactFields.join(", ")}.`,
  ];
}

function baseBranchFromRuntimeContext(runtimeContext: DomainDriverContext["runtimeContext"]): string | undefined {
  const packet = runtimeContext.issue_packet;
  if (typeof packet === "object" && packet !== null && !Array.isArray(packet)) {
    const value = (packet as { base_branch?: unknown }).base_branch;
    if (typeof value === "string" && value.length > 0) return value;
  }
  return undefined;
}

function prNumberFromRuntimeContext(runtimeContext: DomainDriverContext["runtimeContext"]): number | undefined {
  const pr = runtimeContext.pr;
  if (typeof pr === "object" && pr !== null && !Array.isArray(pr)) {
    const value = (pr as { prNumber?: unknown }).prNumber;
    if (typeof value === "number" && Number.isInteger(value) && value > 0) return value;
  }
  return undefined;
}

export function validateWorkerOutput(kind: string, role: string, finalResponse: string, metrics: SoftwareDevMetrics): void {
  if (finalResponse.trim().length === 0) {
    metrics.software_dev_malformed_artifacts_rejected += 1;
    throw new Error(`${kind} ${role} worker returned an empty response`);
  }
  if (/(^|[^A-Za-z0-9])(gh[opsu]_[A-Za-z0-9_]{16,}|sk-[A-Za-z0-9_-]{16,})($|[^A-Za-z0-9_-])/i.test(finalResponse)) {
    metrics.software_dev_malformed_artifacts_rejected += 1;
    metrics.software_dev_driver_secret_leaks += 1;
    throw new Error(`${kind} ${role} worker response contained a secret-shaped value`);
  }
}

function validateVerifierArtifactIfBrowserRequired(
  context: DomainDriverContext,
  artifact: Record<string, unknown>,
  metrics: SoftwareDevMetrics,
): void {
  if (!browserAcceptanceRequired(context)) return;
  try {
    validateArtifactPayload({ ...artifact, browser_required: true });
  } catch (error) {
    if (error instanceof ArtifactValidationError) {
      metrics.software_dev_malformed_artifacts_rejected += 1;
    }
    throw error;
  }
}

function validateArtifactBinding(
  artifact: Record<string, unknown>,
  metrics: SoftwareDevMetrics,
  expected: {
    issueNumber?: number;
    prNumber?: number;
    baseBranch?: string;
    branch?: string;
  },
): void {
  if (expected.issueNumber !== undefined) {
    requireNumberBinding(artifact, metrics, "issue_number", expected.issueNumber);
  }
  if (expected.prNumber !== undefined) {
    requireNumberBinding(artifact, metrics, "pr_number", expected.prNumber);
  }
  if (expected.baseBranch !== undefined) {
    requireStringBinding(artifact, metrics, "base_branch", expected.baseBranch);
  }
  if (expected.branch !== undefined) {
    requireStringBinding(artifact, metrics, "branch", expected.branch);
  }
}

function requireNumberBinding(
  artifact: Record<string, unknown>,
  metrics: SoftwareDevMetrics,
  path: string,
  expected: number,
): void {
  if (artifact[path] === expected) return;
  metrics.software_dev_malformed_artifacts_rejected += 1;
  throw new ArtifactValidationError(
    "ARTIFACT_BINDING_MISMATCH",
    path,
    `${path} must match current execution context value ${expected}`,
  );
}

function requireStringBinding(
  artifact: Record<string, unknown>,
  metrics: SoftwareDevMetrics,
  path: string,
  expected: string,
): void {
  if (artifact[path] === expected) return;
  metrics.software_dev_malformed_artifacts_rejected += 1;
  throw new ArtifactValidationError(
    "ARTIFACT_BINDING_MISMATCH",
    path,
    `${path} must match current execution context value ${expected}`,
  );
}

function parseCanonicalArtifact(
  finalResponse: string,
  metrics: SoftwareDevMetrics,
  input: { role: "implementation" | "verification"; expectedKind: "worker_result" | "evidence_packet" },
): Record<string, unknown> {
  const artifact = parseExactJsonArtifact(finalResponse);
  if (artifact === undefined || typeof artifact !== "object" || artifact === null || Array.isArray(artifact)) {
    metrics.software_dev_malformed_artifacts_rejected += 1;
    throw new Error(`${input.role} worker must return a canonical JSON artifact`);
  }
  try {
    validateArtifactPayload(artifact);
  } catch (error) {
    if (error instanceof ArtifactValidationError) {
      metrics.software_dev_malformed_artifacts_rejected += 1;
    }
    throw error;
  }
  const record = artifact as Record<string, unknown>;
  if (record.artifact_kind !== input.expectedKind) {
    metrics.software_dev_malformed_artifacts_rejected += 1;
    throw new ArtifactValidationError("ARTIFACT_UNKNOWN_KIND", "artifact_kind", `${input.role} worker must return ${input.expectedKind}`);
  }
  return record;
}

function parseImplementationArtifact(
  finalResponse: string,
  metrics: SoftwareDevMetrics,
  expected: { issueNumber: number; roleName: string; baseBranch: string },
): Record<string, unknown> {
  try {
    return parseSoftwareDevAgentResult(finalResponse, {
      expectedArtifactKind: "implementation_result",
      issueNumber: expected.issueNumber,
      role: expected.roleName,
    }).payload;
  } catch {
    const legacy = parseCanonicalArtifact(finalResponse, metrics, {
      role: "implementation",
      expectedKind: "worker_result",
    });
    validateArtifactBinding(legacy, metrics, {
      issueNumber: expected.issueNumber,
      baseBranch: expected.baseBranch,
    });
    return legacy;
  }
}

function parseVerificationArtifact(
  finalResponse: string,
  metrics: SoftwareDevMetrics,
  expected: { issueNumber: number; roleName: string; prNumber: number; baseBranch: string },
): Record<string, unknown> {
  try {
    return parseSoftwareDevAgentResult(finalResponse, {
      expectedArtifactKind: "verification_result",
      issueNumber: expected.issueNumber,
      role: expected.roleName,
    }).payload;
  } catch {
    const legacy = parseCanonicalArtifact(finalResponse, metrics, {
      role: "verification",
      expectedKind: "evidence_packet",
    });
    validateArtifactBinding(legacy, metrics, {
      issueNumber: expected.issueNumber,
      prNumber: expected.prNumber,
      baseBranch: expected.baseBranch,
    });
    return legacy;
  }
}

function parseReleaseArtifact(
  finalResponse: string,
  expected: { issueNumber: number; roleName: string },
): Record<string, unknown> {
  return parseSoftwareDevAgentResult(finalResponse, {
    expectedArtifactKind: "release_result",
    issueNumber: expected.issueNumber,
    role: expected.roleName,
  }).payload;
}

function attachPullRequestToError(error: unknown, pullRequest: PullRequestResult): VerifierArtifactErrorWithPullRequest {
  if (error instanceof Error) {
    (error as VerifierArtifactErrorWithPullRequest).pullRequest = pullRequest;
    return error as VerifierArtifactErrorWithPullRequest;
  }
  const wrapped = new Error(String(error)) as VerifierArtifactErrorWithPullRequest;
  wrapped.pullRequest = pullRequest;
  return wrapped;
}

function parseExactJsonArtifact(finalResponse: string): unknown {
  const trimmed = finalResponse.trim();
  if (trimmed.length === 0) return undefined;
  return parseJsonObject(trimmed);
}

function parseJsonObject(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

function pullRequestResultFromReleaseMetadata(metadata: Record<string, unknown> | undefined, prNumber: number): PullRequestResult {
  return {
    prNumber,
    prUrl: typeof metadata?.prUrl === "string" ? metadata.prUrl : "",
    branch: typeof metadata?.branch === "string" ? metadata.branch : "",
    commitSha: typeof metadata?.commitSha === "string" ? metadata.commitSha : typeof metadata?.headCommit === "string" ? metadata.headCommit : "",
  };
}

function browserAcceptanceRequired(context: DomainDriverContext): boolean {
  const runtimeContext = context.runtimeContext as Record<string, unknown>;
  if (runtimeContext.browser_required === true || runtimeContext.browser_acceptance_required === true) return true;
  return browserAcceptanceMarkerPattern.test(`${context.issue.body}\n${runtimeContextText(runtimeContext)}`);
}

const browserAcceptanceMarkerPattern = /\b(browser acceptance|browser_required|browser required|verify\b[^.]{0,80}\bbrowser|playwright|screenshot)\b/i;

function runtimeContextText(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(runtimeContextText).join("\n");
  if (typeof value === "object" && value !== null) {
    return Object.values(value).map(runtimeContextText).join("\n");
  }
  return "";
}

export function createSoftwareDevCommandPlan(input: {
  projectRoot: string;
  worktreePath: string;
  branch: string;
  baseBranch: string;
  commitMessage: string;
}): { commands: CommandSpec[] } {
  return {
    commands: [
      commandSpec("git", ["worktree", "add", "-b", input.branch, input.worktreePath, input.baseBranch]),
      commandSpec("git", ["-C", input.worktreePath, "add", "-A"]),
      commandSpec("git", ["-C", input.worktreePath, "commit", "-m", input.commitMessage]),
      commandSpec("git", ["-C", input.worktreePath, "push", "origin", input.branch]),
    ],
  };
}

function retryable<T>(operation: string, metrics: SoftwareDevMetrics, action: () => Promise<T>): Promise<T> {
  return action().catch((error) => {
    metrics.software_dev_retryable_effect_failures += 1;
    throw new SoftwareDevRetryableError(`Failed to ${operation}`, error);
  });
}

function retryableCauseSummary(error: unknown): string {
  if (error instanceof Error) {
    const code = typeof (error as { code?: unknown }).code === "string"
      ? `${(error as { code: string }).code}: `
      : "";
    return redactSecrets(`${code}${error.message}`);
  }
  return redactSecrets(String(error));
}

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && typeof (error as { code?: unknown }).code === "string"
    ? (error as { code: string }).code
    : undefined;
}

function isMergeConflictError(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: string }).code === "PR_MERGE_CONFLICT";
}

type SoftwareDevCounterMetric =
  | "merge_conflicts_detected"
  | "merge_conflict_recovery_attempts"
  | "merge_conflict_recovered_prs_merged"
  | "merge_conflict_terminal_failures";

function incrementMetric(metrics: SoftwareDevMetrics, metric: SoftwareDevCounterMetric): void {
  const counters = metrics as Record<SoftwareDevCounterMetric, number | undefined>;
  counters[metric] = (counters[metric] ?? 0) + 1;
}

function initializeMergeConflictMetrics(metrics: SoftwareDevMetrics): void {
  metrics.merge_conflicts_detected ??= 0;
  metrics.merge_conflict_recovery_attempts ??= 0;
  metrics.merge_conflict_recovered_prs_merged ??= 0;
  metrics.merge_conflict_terminal_failures ??= 0;
  metrics.resume_duplicate_prs_created ??= 0;
}
