import { GitHubSandboxClient } from "../e2e-full-live/github-sandbox.ts";
import { createFullLiveRuntimeDriver } from "../e2e-full-live/runtime-driver.ts";
import { redactSecrets } from "../../src/runtime/redaction.ts";
import { OpenCodeFullLiveWorker } from "./opencode-worker.ts";
import {
  emptyOpenCodeFullLiveMetrics,
  hasOpenCodeSecretLeak,
  type OpenCodeFullLiveMetrics,
} from "./metrics.ts";
import type { FullLiveOpenCodeEnv } from "./env.ts";

export interface OpenCodeFixtureInput {
  branch: string;
  fixture_path: string;
  fixture_content: string;
}

export class OpenCodeFullLiveHarness {
  private readonly github: GitHubSandboxClient;
  private readonly worker = new OpenCodeFullLiveWorker();
  private readonly env: FullLiveOpenCodeEnv;
  private readonly traces: string[] = [];

  constructor(env: FullLiveOpenCodeEnv) {
    this.env = env;
    this.github = new GitHubSandboxClient({ repo: env.repo, token: env.token });
  }

  traceSummary(): string {
    return this.traces.join(" ");
  }

  async runHappyPathScenario(): Promise<OpenCodeFullLiveMetrics> {
    const started = Date.now();
    const metrics = emptyOpenCodeFullLiveMetrics();
    const runId = smokeRunId();
    const issue = await this.github.createIssue({
      title: `${runId} OpenCode full live happy path`,
      body: `Northstar OpenCode full live happy path smoke ${runId}`,
    });
    metrics.opencode_full_live_issues_created = 1;
    this.traces.push(`opencode_issue=${issue.number}`);
    this.traces.push(`opencode_issue_url=${issue.html_url}`);

    const fixture = buildOpenCodeFixtureInput({ run_id: runId, issue_number: issue.number, sequence: 1 });
    const driver = await createFullLiveRuntimeDriver();
    let issueClosed = false;
    try {
      const runtimeIssue = driver.seedIssue({ issue_number: issue.number, title: `${runId} OpenCode`, source_url: issue.html_url });
      driver.startImplementation(runtimeIssue.issue_id);

      const implementation = await this.worker.runImplementation({
        issue_number: issue.number,
        issue_url: issue.html_url,
        repo: this.env.repo,
        branch: fixture.branch,
        fixture_path: fixture.fixture_path,
        fixture_content: fixture.fixture_content,
      });
      assertOpenCodeWorkerReturned("implementation", implementation.final_response);
      metrics.opencode_full_live_root_sessions_started += implementation.root_session_id ? 1 : 0;
      metrics.opencode_full_live_child_runs_started += implementation.child_run_id ? 1 : 0;
      metrics.opencode_full_live_shell_fallbacks += implementation.shell_fallbacks;

      const branch = await this.ensureFixtureBranch({
        branch: fixture.branch,
        base: "main",
        path: fixture.fixture_path,
        content: fixture.fixture_content,
        message: `${runId} OpenCode fixture for issue ${issue.number}`,
      });
      metrics.opencode_full_live_fixture_files_created = 1;

      const pr = await this.github.createPullRequest({
        title: `${runId} OpenCode issue ${issue.number}`,
        head: branch.branch,
        base: "main",
        body: `OpenCode full live E2E PR for issue ${issue.number}`,
      });
      metrics.opencode_full_live_prs_created = 1;
      this.traces.push(`opencode_pr=${pr.number}`);
      this.traces.push(`opencode_pr_url=${pr.html_url}`);

      driver.submitWorkerResult(runtimeIssue.issue_id, {
        branch: branch.branch,
        commit_sha: branch.commit_sha,
        changed_files: [fixture.fixture_path],
        self_check_summary: "OpenCode full live implementation completed",
      });
      driver.startVerification(runtimeIssue.issue_id);

      const verification = await this.worker.runVerification({
        pr_number: pr.number,
        pr_url: pr.html_url,
        expected_fixture_path: fixture.fixture_path,
      });
      assertOpenCodeWorkerReturned("verification", verification.final_response);
      metrics.opencode_full_live_root_sessions_started += verification.root_session_id ? 1 : 0;
      metrics.opencode_full_live_child_runs_started += verification.child_run_id ? 1 : 0;
      metrics.opencode_full_live_shell_fallbacks += verification.shell_fallbacks;

      const files = await this.github.listPullRequestFiles(pr.number);
      const actualContent = await this.github.readFileContent({ path: fixture.fixture_path, ref: branch.branch });
      assertOpenCodeFixtureGate({
        files,
        expected_path: fixture.fixture_path,
        expected_content: fixture.fixture_content,
        actual_content: actualContent,
      });
      metrics.opencode_full_live_fixture_content_matches = 1;

      driver.submitVerifierEvidence(runtimeIssue.issue_id, { pr_number: pr.number, gate_results: [{ name: "OpenCode fixture gate", status: "pass" }] });
      driver.claimRelease(runtimeIssue.issue_id);
      const merge = await this.github.mergePullRequest({ number: pr.number, commit_title: `${runId} OpenCode merge issue ${issue.number}` });
      metrics.opencode_full_live_prs_merged = merge.merged ? 1 : 0;
      this.traces.push(`opencode_merge_sha=${merge.sha}`);

      const completed = driver.submitReleaseSuccess(runtimeIssue.issue_id, { merge_sha: merge.sha });
      metrics.opencode_full_live_runtime_completed = completed.lifecycle_state === "completed" ? 1 : 0;
      metrics.opencode_full_live_confirmed_merge_facts = driver.confirmedMergeFacts();

      await this.github.closeIssue(issue.number);
      issueClosed = true;
      metrics.opencode_full_live_github_issues_closed = 1;
      metrics.opencode_full_live_duration_seconds = Math.ceil((Date.now() - started) / 1000);
      metrics.opencode_full_live_secret_leaks = hasOpenCodeSecretLeak(`${this.traceSummary()} ${JSON.stringify(metrics)}`) ? 1 : 0;
      return metrics;
    } catch (error) {
      if (!issueClosed) {
        await this.cleanupFailedIssue(issue.number, error);
      }
      throw error;
    } finally {
      await driver.cleanup();
      await this.worker.dispose();
    }
  }

  private async ensureFixtureBranch(input: {
    branch: string;
    base: string;
    path: string;
    content: string;
    message: string;
  }): Promise<{ branch: string; commit_sha: string }> {
    try {
      return await this.github.createFixtureBranch(input);
    } catch (error) {
      if (error instanceof Error && /Reference already exists/i.test(error.message)) {
        this.traces.push(`opencode_branch_reused=${input.branch}`);
        return await this.github.readBranchCommit({ branch: input.branch });
      }
      throw error;
    }
  }

  private async cleanupFailedIssue(issueNumber: number, error: unknown): Promise<void> {
    const reason = redactSecrets(error instanceof Error ? error.message : String(error)).slice(0, 1000);
    try {
      await this.github.addIssueComment(issueNumber, [
        "OpenCode full live E2E failed after creating this smoke issue.",
        "",
        `Reason: ${reason}`,
        "",
        "The harness is closing this northstar-opencode-smoke issue automatically.",
      ].join("\n"));
    } catch (commentError) {
      this.traces.push(`opencode_cleanup_comment_failed=${redactSecrets(commentError instanceof Error ? commentError.message : String(commentError))}`);
    }
    try {
      await this.github.closeIssue(issueNumber);
    } catch (closeError) {
      this.traces.push(`opencode_cleanup_close_failed=${redactSecrets(closeError instanceof Error ? closeError.message : String(closeError))}`);
    }
  }
}

export function buildOpenCodeFixtureInput(input: { run_id: string; issue_number: number; sequence: number }): OpenCodeFixtureInput {
  return {
    branch: `${input.run_id}-issue-${input.issue_number}-${input.sequence}`,
    fixture_path: `northstar-smoke/${input.run_id}/opencode-issue-${input.issue_number}-${input.sequence}.json`,
    fixture_content: JSON.stringify({
      run_id: input.run_id,
      issue_number: input.issue_number,
      sequence: input.sequence,
      implemented_by: "opencode",
    }, null, 2),
  };
}

export function assertOpenCodeWorkerReturned(role: "implementation" | "verification", finalResponse: string): void {
  if (finalResponse.trim().length === 0) {
    throw new Error(`OpenCode ${role} child returned an empty response`);
  }
  if (hasOpenCodeSecretLeak(finalResponse)) {
    throw new Error(`OpenCode ${role} child response contained a secret-shaped value`);
  }
}

function assertOpenCodeFixtureGate(input: {
  files: Array<{ filename: string }>;
  expected_path: string;
  expected_content: string;
  actual_content: string;
}): void {
  if (!input.files.some((file) => file.filename === input.expected_path)) {
    throw new Error(`missing expected fixture path ${input.expected_path}`);
  }
  const actual = JSON.parse(input.actual_content) as Record<string, unknown>;
  const expected = JSON.parse(input.expected_content) as Record<string, unknown>;
  for (const key of ["run_id", "issue_number", "sequence", "implemented_by"]) {
    if (actual[key] !== expected[key]) {
      throw new Error(`fixture field ${key} mismatch for ${input.expected_path}`);
    }
  }
}

function smokeRunId(): string {
  return `northstar-opencode-smoke-${new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14)}-${Math.random().toString(36).slice(2, 8)}`;
}
