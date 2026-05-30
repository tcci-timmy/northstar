import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GitHubSandboxClient } from "../e2e-full-live/github-sandbox.ts";
import { CodexFullLiveWorker } from "../e2e-full-live/codex-worker.ts";
import { OpenCodeFullLiveWorker } from "../e2e-full-live-opencode/opencode-worker.ts";
import { createProductionOrchestrator } from "../../src/orchestrator/cycle.ts";
import type { DomainDriver, PullRequestResult, ReleaseResult, StagePreparation } from "../../src/orchestrator/domain-driver.ts";
import { SqliteControlPlaneStore } from "../../src/runtime/store.ts";
import type { HostAdapter, HostChildRunResult, StartBackgroundChildRequest, StartRootSessionRequest } from "../../src/types/host.ts";
import { redactSecrets } from "../../src/runtime/redaction.ts";

const sandboxRepo = "paulpai0412/northstar-live-sandbox";

interface ProductionLiveMetrics {
  production_live_issues_created: number;
  production_live_opencode_runs_completed: number;
  production_live_codex_runs_completed: number;
  production_live_prs_created: number;
  production_live_prs_merged: number;
  production_live_completed: number;
  production_live_confirmed_merge_facts: number;
  production_live_github_issues_closed: number;
  production_live_secret_leaks: number;
  production_live_shell_fallbacks: number;
}

test("production live E2E clear-skips without live flag", (t) => {
  if (process.env.NORTHSTAR_PRODUCTION_LIVE !== "1") {
    t.skip("Set NORTHSTAR_PRODUCTION_LIVE=1 to run production live E2E.");
    return;
  }

  assert.ok(process.env.GITHUB_TOKEN, "GITHUB_TOKEN is required");
  assert.equal(process.env.NORTHSTAR_LIVE_GITHUB_REPO, sandboxRepo);
});

test("production live E2E requires real GitHub and SDK-backed production path", async (t) => {
  if (process.env.NORTHSTAR_PRODUCTION_LIVE !== "1") {
    t.skip("Set NORTHSTAR_PRODUCTION_LIVE=1 to run production live E2E.");
    return;
  }

  const missing = ["GITHUB_TOKEN", "NORTHSTAR_LIVE_GITHUB_REPO"].filter((key) => !process.env[key]);
  if (missing.length > 0) {
    throw new Error(`Missing production live E2E configuration: ${missing.join(", ")}`);
  }
  assert.equal(process.env.NORTHSTAR_LIVE_GITHUB_REPO, sandboxRepo);

  const metrics = emptyProductionLiveMetrics();
  const github = new GitHubSandboxClient({
    repo: sandboxRepo,
    token: process.env.GITHUB_TOKEN!,
  });

  await runProductionLiveFlow({ kind: "opencode", github, metrics });
  await runProductionLiveFlow({ kind: "codex", github, metrics });
  t.diagnostic(formatProductionLiveSummary(metrics));

  assert.equal(metrics.production_live_issues_created, 2);
  assert.equal(metrics.production_live_opencode_runs_completed, 1);
  assert.equal(metrics.production_live_codex_runs_completed, 1);
  assert.equal(metrics.production_live_prs_created, 2);
  assert.equal(metrics.production_live_prs_merged, 2);
  assert.equal(metrics.production_live_completed, 2);
  assert.equal(metrics.production_live_confirmed_merge_facts, 2);
  assert.equal(metrics.production_live_github_issues_closed, 2);
  assert.equal(metrics.production_live_secret_leaks, 0);
  assert.equal(metrics.production_live_shell_fallbacks, 0);
});

function formatProductionLiveSummary(metrics: ProductionLiveMetrics): string {
  return Object.entries(metrics).map(([key, value]) => `${key}=${value}`).join(" ");
}

function emptyProductionLiveMetrics(): ProductionLiveMetrics {
  return {
    production_live_issues_created: 0,
    production_live_opencode_runs_completed: 0,
    production_live_codex_runs_completed: 0,
    production_live_prs_created: 0,
    production_live_prs_merged: 0,
    production_live_completed: 0,
    production_live_confirmed_merge_facts: 0,
    production_live_github_issues_closed: 0,
    production_live_secret_leaks: 0,
    production_live_shell_fallbacks: 0,
  };
}

async function runProductionLiveFlow(input: {
  kind: "opencode" | "codex";
  github: GitHubSandboxClient;
  metrics: ProductionLiveMetrics;
}): Promise<void> {
  const runId = `northstar-production-live-${input.kind}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const issue = await input.github.createIssue({
    title: `${runId} production orchestrator`,
    body: `Production orchestrator live E2E for ${input.kind}: ${runId}`,
  });
  input.metrics.production_live_issues_created += 1;

  const dir = await mkdtemp(join(tmpdir(), `northstar-production-live-${input.kind}-`));
  const store = SqliteControlPlaneStore.open(join(dir, "control-plane.sqlite"));
  const host = new QueuedLiveHostAdapter();
  const worker = input.kind === "opencode" ? new OpenCodeFullLiveWorker() : new CodexFullLiveWorker();
  const domain = new LiveSoftwareDevDomainDriver({
    kind: input.kind,
    runId,
    issueNumber: issue.number,
    issueUrl: issue.html_url,
    github: input.github,
    host,
    worker,
    metrics: input.metrics,
  });
  let issueClosed = false;

  try {
    const orchestrator = createProductionOrchestrator({
      store,
      host,
      domain,
      workflowPath: "tests/fixtures/workflows/issue-to-pr-release.yaml",
      now: () => new Date().toISOString(),
      leaseTimeoutSeconds: 600,
      roleOverrides: {},
    });

    await orchestrator.intakeIssue({
      issueNumber: issue.number,
      title: `${runId} production orchestrator`,
      body: `Production orchestrator live E2E for ${input.kind}: ${runId}`,
      sourceUrl: issue.html_url,
      labels: ["northstar:production-live"],
    });
    await orchestrator.startIssue({ issueId: `github:${issue.number}` });
    await orchestrator.reconcileIssue({ issueId: `github:${issue.number}` });
    await orchestrator.releaseIssue({ issueId: `github:${issue.number}`, autoRelease: true });
    const inspect = orchestrator.inspectIssue({ issueId: `github:${issue.number}` });

    if (inspect.lifecycle_state !== "completed") {
      throw new Error(`expected completed lifecycle for ${input.kind}, got ${inspect.lifecycle_state}`);
    }
    if (input.kind === "opencode") input.metrics.production_live_opencode_runs_completed += 1;
    if (input.kind === "codex") input.metrics.production_live_codex_runs_completed += 1;
    input.metrics.production_live_completed += 1;
    input.metrics.production_live_confirmed_merge_facts += 1;
    issueClosed = true;
  } catch (error) {
    if (!issueClosed) {
      await cleanupIssue(input.github, issue.number, error);
    }
    throw error;
  } finally {
    store.close();
    await worker.dispose?.();
    await rm(dir, { recursive: true, force: true });
  }
}

interface LiveWorker {
  runImplementation(input: {
    issue_number: number;
    issue_url: string;
    repo: string;
    branch: string;
    fixture_path: string;
    fixture_content: string;
  }): Promise<{ root_session_id: string; child_run_id: string; session_id?: string; final_response: string; shell_fallbacks: 0 }>;
  runVerification(input: {
    pr_number: number;
    pr_url: string;
    expected_fixture_path: string;
  }): Promise<{ root_session_id: string; child_run_id: string; session_id?: string; final_response: string; shell_fallbacks: 0 }>;
  dispose?(): Promise<void>;
}

class LiveSoftwareDevDomainDriver implements DomainDriver {
  private readonly kind: "opencode" | "codex";
  private readonly runId: string;
  private readonly issueNumber: number;
  private readonly issueUrl: string;
  private readonly github: GitHubSandboxClient;
  private readonly host: QueuedLiveHostAdapter;
  private readonly worker: LiveWorker;
  private readonly metrics: ProductionLiveMetrics;
  private readonly branch: string;
  private readonly fixturePath: string;
  private readonly fixtureContent: string;
  private prNumber = 0;

  constructor(input: {
    kind: "opencode" | "codex";
    runId: string;
    issueNumber: number;
    issueUrl: string;
    github: GitHubSandboxClient;
    host: QueuedLiveHostAdapter;
    worker: LiveWorker;
    metrics: ProductionLiveMetrics;
  }) {
    this.kind = input.kind;
    this.runId = input.runId;
    this.issueNumber = input.issueNumber;
    this.issueUrl = input.issueUrl;
    this.github = input.github;
    this.host = input.host;
    this.worker = input.worker;
    this.metrics = input.metrics;
    this.branch = `${input.runId}-issue-${input.issueNumber}`;
    this.fixturePath = `northstar-production-live/${input.runId}/issue-${input.issueNumber}.json`;
    this.fixtureContent = JSON.stringify({
      run_id: input.runId,
      issue_number: input.issueNumber,
      host: input.kind,
      production_orchestrator: true,
    }, null, 2);
  }

  async prepareStage(): Promise<StagePreparation> {
    const implementation = await this.worker.runImplementation({
      issue_number: this.issueNumber,
      issue_url: this.issueUrl,
      repo: sandboxRepo,
      branch: this.branch,
      fixture_path: this.fixturePath,
      fixture_content: this.fixtureContent,
    });
    ensureWorkerOutput(this.kind, "implementation", implementation.final_response);
    this.metrics.production_live_shell_fallbacks += implementation.shell_fallbacks;
    this.host.enqueue({
      rootSessionId: implementation.root_session_id,
      childRunId: implementation.child_run_id,
      sessionId: implementation.session_id ?? implementation.child_run_id,
    });
    return {
      worktreePath: `live://${this.kind}/${this.runId}`,
      branch: this.branch,
    };
  }

  async finalizeWorkerArtifact(): Promise<PullRequestResult> {
    const branch = await this.ensureFixtureBranch();
    const pr = await this.github.createPullRequest({
      title: `${this.runId} issue ${this.issueNumber}`,
      head: branch.branch,
      base: "main",
      body: `Production live E2E PR for ${this.issueUrl}`,
    });
    this.prNumber = pr.number;
    this.metrics.production_live_prs_created += 1;

    const verification = await this.worker.runVerification({
      pr_number: pr.number,
      pr_url: pr.html_url,
      expected_fixture_path: this.fixturePath,
    });
    ensureWorkerOutput(this.kind, "verification", verification.final_response);
    this.metrics.production_live_shell_fallbacks += verification.shell_fallbacks;
    this.host.enqueue({
      rootSessionId: verification.root_session_id,
      childRunId: verification.child_run_id,
      sessionId: verification.session_id ?? verification.child_run_id,
    });

    return {
      prNumber: pr.number,
      prUrl: pr.html_url,
      branch: branch.branch,
      commitSha: branch.commit_sha,
    };
  }

  private async ensureFixtureBranch(): Promise<{ branch: string; commit_sha: string }> {
    try {
      return await this.github.createFixtureBranch({
        branch: this.branch,
        base: "main",
        path: this.fixturePath,
        content: this.fixtureContent,
        message: `${this.runId} production live fixture`,
      });
    } catch (error) {
      if (error instanceof Error && /Reference already exists/i.test(error.message)) {
        return await this.github.readBranchCommit({ branch: this.branch });
      }
      throw error;
    }
  }

  async releaseVerifiedItem(): Promise<ReleaseResult> {
    const merge = await this.github.mergePullRequest({
      number: this.prNumber,
      commit_title: `${this.runId} production live merge`,
    });
    this.metrics.production_live_prs_merged += merge.merged ? 1 : 0;
    await this.github.closeIssue(this.issueNumber);
    this.metrics.production_live_github_issues_closed += 1;
    return {
      confirmed: merge.merged,
      mergeSha: merge.sha,
    };
  }
}

class QueuedLiveHostAdapter implements HostAdapter {
  private readonly queue: Array<{ rootSessionId: string; childRunId: string; sessionId: string }> = [];
  private pending: { rootSessionId: string; childRunId: string; sessionId: string } | undefined;

  enqueue(run: { rootSessionId: string; childRunId: string; sessionId: string }): void {
    this.queue.push(run);
  }

  startRootSession(_request: StartRootSessionRequest): { root_session_id: string } {
    this.pending = this.queue.shift();
    if (!this.pending) throw new Error("Live host queue is empty; SDK worker did not produce a root session");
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

function ensureWorkerOutput(kind: string, role: string, finalResponse: string): void {
  if (finalResponse.trim().length === 0) {
    throw new Error(`${kind} ${role} worker returned an empty response`);
  }
  if (/gh[opsu]_[A-Za-z0-9_]+|sk-[A-Za-z0-9_-]+/i.test(finalResponse)) {
    throw new Error(`${kind} ${role} worker response contained a secret-shaped value`);
  }
}

async function cleanupIssue(github: GitHubSandboxClient, issueNumber: number, error: unknown): Promise<void> {
  const reason = redactSecrets(error instanceof Error ? error.message : String(error)).slice(0, 1000);
  try {
    await github.addIssueComment(issueNumber, `Production live E2E failed and cleaned up this issue.\n\nReason: ${reason}`);
  } catch {
    // Best-effort cleanup only.
  }
  try {
    await github.closeIssue(issueNumber);
  } catch {
    // Best-effort cleanup only.
  }
}
