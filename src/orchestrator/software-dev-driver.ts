import { commandSpec, type CommandSpec } from "../adapters/platform/process.ts";
import { ArtifactValidationError, validateArtifactPayload } from "../runtime/artifacts.ts";
import { redactSecrets } from "../runtime/redaction.ts";
import type { HostAdapter, HostChildRunResult, StartBackgroundChildRequest, StartRootSessionRequest } from "../types/host.ts";
import type {
  DomainDriver,
  DomainDriverContext,
  FinalizeWorkerArtifactInput,
  PullRequestResult,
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
  dispose?(): Promise<void>;
}

export interface SoftwareDevWorkerInput {
  issue_number: number;
  issue_url: string;
  repo: string;
  branch: string;
  worktree_path?: string;
  fixture_path: string;
  fixture_content: string;
  prompt: string;
}

export interface SoftwareDevVerificationInput {
  pr_number: number;
  pr_url: string;
  expected_fixture_path: string;
  prompt: string;
}

export interface SoftwareDevWorkerResult {
  root_session_id: string;
  child_run_id: string;
  session_id?: string;
  final_response: string;
  shell_fallbacks: 0;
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
  private readonly queue: Array<{ rootSessionId: string; childRunId: string; sessionId: string }> = [];
  private pending: { rootSessionId: string; childRunId: string; sessionId: string } | undefined;
  private generated = 0;

  enqueue(run: { rootSessionId: string; childRunId: string; sessionId: string }): void {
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
    return { root_session_id: this.pending.rootSessionId };
  }

  startBackgroundChild(request: StartBackgroundChildRequest): HostChildRunResult {
    if (!this.pending) throw new Error("Live host root session was not started before child dispatch");
    const run = this.pending;
    this.pending = undefined;
    return {
      child_run_id: run.childRunId,
      root_session_id: request.root_session_id,
      session_id: run.sessionId,
      status: "running",
      agent: request.role.agent,
      load_skills: request.role.load_skills,
    };
  }

  recordHeartbeat(): { status: "recorded" } {
    return { status: "recorded" };
  }

  readRootStatus(): { status: "live" } {
    return { status: "live" };
  }

  readChildStatus(): { status: string } {
    return { status: "running" };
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
    await this.runImplementationWorker(input);
    const branch = this.worktree ? await this.commitPreparedWorktree(input) : await this.ensureFixtureBranch(input);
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
    });
    const prResult = {
      prNumber: pr.number,
      prUrl: pr.html_url,
      branch: branch.branch,
      commitSha: branch.commit_sha,
    };
    await this.runAndValidateVerification(input, prResult, prompt);

    return prResult;
  }

  async recoverVerifierArtifact(input: RecoverVerifierArtifactInput): Promise<PullRequestResult> {
    const worktreePath = (this.worktreePath || (input.runtimeContext.worktree_path as string | undefined)) ?? `live://${this.kind}/${this.runId}`;
    const prompt = [
      buildSoftwareDevPrompt({
        context: input,
        worktreePath,
        branch: input.pullRequest.branch,
        expectedArtifactFields: ["schema_version", "artifact_kind", "issue_number", "role", "status", "pr_number", "evidence", "browser_evidence", "recovery"],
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

  private async runImplementationWorker(input: DomainDriverContext): Promise<void> {
    const branch = this.branch || String(input.runtimeContext.branch ?? `${this.runId}-issue-${input.issue.number}`);
    const worktreePath = this.worktreePath || (typeof input.runtimeContext.worktree_path === "string" ? input.runtimeContext.worktree_path : undefined);
    const prompt = buildSoftwareDevPrompt({
      context: input,
      worktreePath: worktreePath ?? `live://${this.kind}/${this.runId}`,
      branch,
      expectedArtifactFields: ["branch", "commit_sha", "changed_files"],
    });
    const implementation = await this.worker.runImplementation({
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
    this.metrics.software_dev_driver_shell_fallbacks += implementation.shell_fallbacks;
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
    const prNumber = Number(input.releaseMetadata?.prNumber ?? this.prNumber);
    if (!Number.isInteger(prNumber) || prNumber <= 0) {
      throw new SoftwareDevRetryableError("Cannot release software-dev item without PR metadata");
    }

    const maxRecoveryAttempts = this.metrics.maxRecoveryAttempts ?? 2;
    let recoveryAttempts = 0;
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
        await this.recoverMergeConflict(input, prNumber);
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
        };
      }
      return {
        confirmed: merge.merged,
        mergeSha: merge.sha,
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

  async reconcileExternalCompletion(input: DomainDriverContext): Promise<ExternalCompletionResult | undefined> {
    if (!this.github.findMergedPullRequestForIssue) {
      return undefined;
    }
    const branch = this.branch || String(input.runtimeContext.branch ?? `${this.runId}-issue-${input.issue.number}`);
    const merged = await this.github.findMergedPullRequestForIssue({
      issueNumber: input.issue.number,
      branch,
      base: this.baseBranch,
    });
    if (!merged?.merge_commit_sha) {
      return undefined;
    }
    return {
      completed: true,
      prNumber: merged.number,
      prUrl: merged.html_url,
      branch,
      commitSha: merged.head_sha,
      mergeSha: merged.merge_commit_sha,
    };
  }

  private async recoverMergeConflict(input: ReleaseVerifiedItemInput, prNumber: number): Promise<void> {
    const branch = this.branch || String(input.releaseMetadata?.branch ?? "");
    const worktreePath = (this.worktreePath || (input.runtimeContext.worktree_path as string | undefined)) ?? `live://${this.kind}/${this.runId}`;
    const prompt = [
      buildSoftwareDevPrompt({
        context: { ...input, stage: { name: "implementation" } },
        worktreePath,
        branch,
        expectedArtifactFields: ["branch", "commit_sha", "changed_files", "merge_conflict_recovery"],
      }),
      "",
      "Recovery context:",
      "- Previous PR had merge conflict.",
      "- Rebase or update the existing issue branch against the latest base branch.",
      "- Preserve the source issue acceptance criteria.",
      "- Do not create a second PR.",
    ].join("\n");
    const implementation = await this.worker.runImplementation({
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
    this.metrics.software_dev_driver_shell_fallbacks += implementation.shell_fallbacks;
    this.host.enqueue({
      rootSessionId: implementation.root_session_id,
      childRunId: implementation.child_run_id,
      sessionId: implementation.session_id ?? implementation.child_run_id,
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
    });
    await this.runAndValidateVerification(input, {
      prNumber,
      prUrl,
      branch: committed.branch,
      commitSha: committed.commit_sha,
    }, verificationPrompt);
  }

  private async runAndValidateVerification(
    input: DomainDriverContext,
    pullRequest: PullRequestResult,
    prompt: string,
  ): Promise<void> {
    const verification = await this.worker.runVerification({
      pr_number: pullRequest.prNumber,
      pr_url: pullRequest.prUrl,
      expected_fixture_path: this.fixturePath,
      prompt,
    });
    try {
      validateWorkerOutput(this.kind, "verification", verification.final_response, this.metrics);
      validateVerifierArtifactIfBrowserRequired(input, verification.final_response, this.metrics, {
        pullRequest,
        baseBranch: this.baseBranch,
      });
    } catch (error) {
      throw attachPullRequestToError(error, pullRequest);
    }
    this.metrics.software_dev_driver_shell_fallbacks += verification.shell_fallbacks;
    this.host.enqueue({
      rootSessionId: verification.root_session_id,
      childRunId: verification.child_run_id,
      sessionId: verification.session_id ?? verification.child_run_id,
    });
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

  const rendered = template
    .replaceAll("{{issue_title}}", input.context.issue.title)
    .replaceAll("{{issue_body}}", input.context.issue.body)
    .replaceAll("{{stage_name}}", input.context.stage.name)
    .replaceAll("{{role_name}}", input.context.role.name)
    .replaceAll("{{worktree_path}}", input.worktreePath)
    .replaceAll("{{branch}}", input.branch)
    .replaceAll("{{expected_artifact_fields}}", input.expectedArtifactFields.join(", "));
  return [
    rendered,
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

export function validateWorkerOutput(kind: string, role: string, finalResponse: string, metrics: SoftwareDevMetrics): void {
  if (finalResponse.trim().length === 0) {
    metrics.software_dev_malformed_artifacts_rejected += 1;
    throw new Error(`${kind} ${role} worker returned an empty response`);
  }
  if (/gh[opsu]_[A-Za-z0-9_]+|sk-[A-Za-z0-9_-]+/i.test(finalResponse)) {
    metrics.software_dev_malformed_artifacts_rejected += 1;
    metrics.software_dev_driver_secret_leaks += 1;
    throw new Error(`${kind} ${role} worker response contained a secret-shaped value`);
  }
}

function validateVerifierArtifactIfBrowserRequired(
  context: DomainDriverContext,
  finalResponse: string,
  metrics: SoftwareDevMetrics,
  options: { pullRequest?: PullRequestResult; baseBranch?: string } = {},
): void {
  if (!browserAcceptanceRequired(context)) return;
  const artifact = extractStructuredVerifierArtifact(finalResponse);
  if (artifact === undefined) {
    metrics.software_dev_malformed_artifacts_rejected += 1;
    throw new Error("browser acceptance requires a structured verifier evidence artifact");
  }
  if (typeof artifact !== "object" || artifact === null || Array.isArray(artifact)) {
    metrics.software_dev_malformed_artifacts_rejected += 1;
    throw new Error("browser acceptance requires a structured verifier evidence artifact");
  }
  try {
    validateArtifactPayload({ ...normalizeVerifierEvidenceArtifact(artifact as Record<string, unknown>, context, options), browser_required: true });
  } catch (error) {
    if (error instanceof ArtifactValidationError) {
      metrics.software_dev_malformed_artifacts_rejected += 1;
    }
    throw error;
  }
}

function normalizeVerifierEvidenceArtifact(
  artifact: Record<string, unknown>,
  context: DomainDriverContext,
  options: { pullRequest?: PullRequestResult; baseBranch?: string },
): Record<string, unknown> {
  if (!looksLikeVerifierEvidence(artifact)) return artifact;
  const normalized = {
    schema_version: "1.0",
    issue_number: context.issue.number,
    role: context.role.name,
    observed_at: new Date().toISOString(),
    summary: "verifier evidence",
    retryable: false,
    pr_number: options.pullRequest?.prNumber,
    base_branch: options.baseBranch ?? baseBranchFromContext(context) ?? "main",
    gate_results: [{ name: "verifier evidence", status: "pass" }],
    verifier: { role: context.role.name },
    ...artifact,
  };
  if (artifact.artifact_kind !== "evidence_packet") {
    normalized.artifact_kind = "evidence_packet";
  }
  if (artifact.status === "passed" || artifact.status === "completed" || artifact.status === "success") {
    normalized.status = "pass";
  }
  normalized.issue_number = canonicalNumber(normalized.issue_number, context.issue.number);
  normalized.pr_number = canonicalNumber(normalized.pr_number, options.pullRequest?.prNumber);
  return normalized;
}

function canonicalNumber(value: unknown, fallback: number | undefined): unknown {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    return Number(value);
  }
  return fallback ?? value;
}

function baseBranchFromContext(context: DomainDriverContext): string | undefined {
  const packet = context.runtimeContext.issue_packet;
  if (typeof packet !== "object" || packet === null) return undefined;
  const value = (packet as { base_branch?: unknown }).base_branch;
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function looksLikeVerifierEvidence(artifact: Record<string, unknown>): boolean {
  return artifact.browser_evidence !== undefined ||
    artifact.pr_number !== undefined ||
    artifact.gate_results !== undefined ||
    artifact.verifier !== undefined;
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

function extractStructuredVerifierArtifact(finalResponse: string): unknown {
  const trimmed = finalResponse.trim();
  if (trimmed.length === 0) return undefined;
  const direct = parseJsonObject(trimmed);
  if (direct !== undefined) return direct;

  const fencedBlocks = [...trimmed.matchAll(/```(?:json|northstar:evidence_packet)?\s*\n([\s\S]*?)```/gi)];
  for (const block of fencedBlocks) {
    const parsed = parseJsonObject(block[1]?.trim() ?? "");
    if (parsed !== undefined) return parsed;
  }
  return undefined;
}

function parseJsonObject(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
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
