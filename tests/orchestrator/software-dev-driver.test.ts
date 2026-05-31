import test from "node:test";
import assert from "node:assert/strict";
import {
  buildSoftwareDevPrompt,
  createSoftwareDevCommandPlan,
  QueuedHostSessionBridge,
  SoftwareDevDomainDriver,
  SoftwareDevRetryableError,
  validateWorkerOutput,
} from "../../src/orchestrator/software-dev-driver.ts";
import type { DomainDriverContext } from "../../src/orchestrator/domain-driver.ts";

test("software-dev prompt uses workflow template and issue/worktree context", () => {
  const prompt = buildSoftwareDevPrompt({
    context: domainContext({
      prompt_template: "Implement {{issue_title}} at {{worktree_path}} on {{branch}} with {{expected_artifact_fields}}",
    }),
    worktreePath: "/tmp/northstar/worktrees/issue-7",
    branch: "northstar/7-template",
    expectedArtifactFields: ["branch", "commit_sha", "changed_files"],
  });

  assert.match(prompt, /Implement Template issue/);
  assert.match(prompt, /\/tmp\/northstar\/worktrees\/issue-7/);
  assert.match(prompt, /northstar\/7-template/);
  assert.match(prompt, /branch, commit_sha, changed_files/);
  assert.match(prompt, /Do not leave long-running foreground commands/);
  assert.match(prompt, /npm run dev/);
});

test("software-dev prompt has deterministic default when template is omitted", () => {
  const prompt = buildSoftwareDevPrompt({
    context: domainContext({}),
    worktreePath: "/tmp/northstar/worktrees/issue-7",
    branch: "northstar/7-default",
    expectedArtifactFields: ["branch", "commit_sha"],
  });

  assert.match(prompt, /Issue title: Template issue/);
  assert.match(prompt, /Issue body: Body details/);
  assert.match(prompt, /Stage: implementation/);
  assert.match(prompt, /Role: issue_worker/);
  assert.match(prompt, /Expected artifact fields: branch, commit_sha/);
  assert.match(prompt, /Use build, unit, coverage, or Playwright commands that terminate/);
});

test("software-dev driver reuses an existing branch and queues live host sessions", async () => {
  const host = new QueuedHostSessionBridge();
  const metrics = emptyMetrics();
  const github = new RecordingGitHub({ createBranchError: new Error("Reference already exists") });
  const worker = new RecordingWorker();
  const driver = new SoftwareDevDomainDriver({
    repo: "owner/repo",
    kind: "codex",
    runId: "northstar-test",
    github,
    worker,
    host,
    metrics,
  });

  const prepared = await driver.prepareStage(domainContext({}));
  const root = host.startRootSession({
    issue_id: "github:7",
    role_name: "issue_worker",
    role: domainContext({}).role.definition,
  });
  const child = host.startBackgroundChild({
    issue_id: "github:7",
    lease_id: "lease-1",
    root_session_id: root.root_session_id,
    role_name: "issue_worker",
    role: domainContext({}).role.definition,
  });
  const pr = await driver.finalizeWorkerArtifact({ ...domainContext({}), branch: prepared.branch, changedFiles: ["fixture.json"] });

  assert.equal(prepared.branch, "northstar-test-issue-7");
  assert.equal(child.child_run_id, "child-implementation-1");
  assert.equal(pr.branch, "northstar-test-issue-7");
  assert.equal(pr.commitSha, "reused-branch-sha");
  assert.equal(metrics.software_dev_branch_reuse_cases, 1);
  assert.equal(metrics.software_dev_driver_shell_fallbacks, 0);
  assert.deepEqual(github.calls, ["createFixtureBranch", "readBranchCommit", "createOrReusePullRequest"]);
  assert.match(worker.implementationPrompt, /Template issue/);
});

test("software-dev driver preserves prepared safe branch when orchestrator passes generic issue branch", async () => {
  const github = new RecordingGitHub();
  const driver = new SoftwareDevDomainDriver({
    repo: "owner/repo",
    kind: "codex",
    runId: "northstar-test",
    github,
    worker: new RecordingWorker(),
    host: new QueuedHostSessionBridge(),
    metrics: emptyMetrics(),
  });

  await driver.prepareStage(domainContext({}));
  const pr = await driver.finalizeWorkerArtifact({ ...domainContext({}), branch: "northstar/github:7", changedFiles: ["fixture.json"] });

  assert.equal(pr.branch, "northstar-test-issue-7");
  assert.equal(github.createdBranch, "northstar-test-issue-7");
});

test("software-dev driver prepares real issue worktree and commits pushed branch after worker", async () => {
  const calls: string[] = [];
  const driver = new SoftwareDevDomainDriver({
    repo: "owner/repo",
    kind: "codex",
    runId: "northstar-test",
    github: new RecordingGitHub({ calls }),
    worker: new RecordingWorker(calls),
    host: new QueuedHostSessionBridge(),
    metrics: emptyMetrics(),
    baseBranch: "main",
    worktree: {
      prepareIssueWorktree: async () => {
        calls.push("prepare-worktree");
        return { path: "/repo/.northstar/runtime/worktrees/issue-7-template-issue", branch: "northstar/issue-7-template-issue" };
      },
      commitAndPush: async () => {
        calls.push("commit-push");
      },
    },
  });

  const prep = await driver.prepareStage(domainContext({}));
  assert.equal(prep.worktreePath, "/repo/.northstar/runtime/worktrees/issue-7-template-issue");
  assert.equal(prep.branch, "northstar/issue-7-template-issue");

  await driver.finalizeWorkerArtifact({ ...domainContext({}), branch: prep.branch, changedFiles: ["fixture.json"] });

  assert.deepEqual(calls, ["prepare-worktree", "implementation-worker", "commit-push", "createPullRequest", "verification-worker"]);
});

test("software-dev driver reuses existing PR and does not duplicate", async () => {
  const github = new RecordingGitHub({ reusedPr: true });
  const driver = new SoftwareDevDomainDriver({
    repo: "owner/repo",
    kind: "codex",
    runId: "northstar-test",
    github,
    worker: new RecordingWorker(),
    host: new QueuedHostSessionBridge(),
    metrics: emptyMetrics(),
    worktree: {
      prepareIssueWorktree: async () => ({ path: "/repo/.northstar/runtime/worktrees/issue-7-template-issue", branch: "northstar/issue-7-template-issue" }),
      commitAndPush: async () => undefined,
    },
  });

  await driver.prepareStage(domainContext({}));
  const result = await driver.finalizeWorkerArtifact({ ...domainContext({}), branch: "northstar/issue-7-template-issue", changedFiles: ["fixture.json"] });

  assert.equal(result.prNumber, 10);
  assert.equal(github.createdPrCount, 0);
});

test("software-dev driver rejects malformed worker output and records metric", () => {
  const metrics = emptyMetrics();

  assert.throws(() => validateWorkerOutput("codex", "implementation", "", metrics), /empty response/);
  assert.throws(() => validateWorkerOutput("codex", "implementation", "token sk-test-secret", metrics), /secret-shaped/);
  assert.equal(metrics.software_dev_malformed_artifacts_rejected, 2);
});

test("software-dev driver wraps retryable GitHub failures", async () => {
  const driver = new SoftwareDevDomainDriver({
    repo: "owner/repo",
    kind: "codex",
    runId: "northstar-test",
    github: new RecordingGitHub({ createBranchError: new Error("rate limited") }),
    worker: new RecordingWorker(),
    host: new QueuedHostSessionBridge(),
    metrics: emptyMetrics(),
  });

  await assert.rejects(
    () => driver.finalizeWorkerArtifact({ ...domainContext({}), branch: "northstar-test-issue-7", changedFiles: ["fixture.json"] }),
    (error) => error instanceof SoftwareDevRetryableError && error.code === "SOFTWARE_DEV_RETRYABLE_EFFECT_FAILURE",
  );
});

test("software-dev command plan uses argv arrays and avoids root checkout", () => {
  const plan = createSoftwareDevCommandPlan({
    projectRoot: "/repo",
    worktreePath: "/repo/.northstar/runtime/worktrees/issue-7",
    branch: "northstar/7",
    baseBranch: "main",
    commitMessage: "northstar issue 7",
  });

  assert.equal(plan.commands.every((command) => Array.isArray(command.argv)), true);
  assert.equal(plan.commands.some((command) => command.argv.join(" ") === "git checkout main"), false);
  assert.equal(plan.commands.some((command) => command.argv.join(" ") === "git switch main"), false);
  assert.equal(plan.commands.some((command) => command.argv.some((part) => /&&|\|\||;/.test(part))), false);
});

function domainContext(roleOverride: Record<string, unknown>): DomainDriverContext {
  return {
    issue: {
      id: "github:7",
      number: 7,
      title: "Template issue",
      body: "Body details",
      sourceUrl: "https://github.test/issues/7",
    },
    workflow: {
      id: "issue_to_pr_release",
      domain: "software_development",
    },
    stage: {
      name: "implementation",
    },
    role: {
      name: "issue_worker",
      definition: {
        run_mode: "background_child",
        agent: "build",
        load_skills: ["tdd"],
        timeout_seconds: 600,
        ...roleOverride,
      },
    },
    runtimeContext: {},
  };
}

function emptyMetrics() {
  return {
    software_dev_branch_reuse_cases: 0,
    software_dev_retryable_effect_failures: 0,
    software_dev_malformed_artifacts_rejected: 0,
    software_dev_completed_reversals: 0,
    software_dev_driver_live_completed: 0,
    software_dev_driver_secret_leaks: 0,
    software_dev_driver_shell_fallbacks: 0,
  };
}

class RecordingWorker {
  implementationPrompt = "";
  private readonly calls?: string[];

  constructor(calls?: string[]) {
    this.calls = calls;
  }

  async runImplementation(input: { prompt: string }) {
    this.calls?.push("implementation-worker");
    this.implementationPrompt = input.prompt;
    return {
      root_session_id: "root-implementation-1",
      child_run_id: "child-implementation-1",
      session_id: "session-implementation-1",
      final_response: "implementation complete",
      shell_fallbacks: 0 as const,
    };
  }

  async runVerification() {
    this.calls?.push("verification-worker");
    return {
      root_session_id: "root-verification-1",
      child_run_id: "child-verification-1",
      session_id: "session-verification-1",
      final_response: "verification complete",
      shell_fallbacks: 0 as const,
    };
  }
}

class RecordingGitHub {
  readonly calls: string[] = [];
  createdBranch = "";
  createdPrCount = 0;
  private readonly externalCalls?: string[];
  private readonly options: { createBranchError?: Error; calls?: string[]; reusedPr?: boolean };

  constructor(options: { createBranchError?: Error; calls?: string[]; reusedPr?: boolean } = {}) {
    this.options = options;
    this.externalCalls = options.calls;
  }

  async createFixtureBranch(input: { branch: string }) {
    this.calls.push("createFixtureBranch");
    if (this.options.createBranchError) throw this.options.createBranchError;
    this.createdBranch = input.branch;
    return { branch: input.branch, commit_sha: "created-branch-sha" };
  }

  async readBranchCommit() {
    this.calls.push("readBranchCommit");
    return { branch: "northstar-test-issue-7", commit_sha: "reused-branch-sha" };
  }

  async createPullRequest() {
    this.calls.push("createPullRequest");
    this.externalCalls?.push("createPullRequest");
    this.createdPrCount += 1;
    return { number: 17, html_url: "https://github.test/pull/17" };
  }

  async createOrReusePullRequest() {
    this.calls.push("createOrReusePullRequest");
    if (this.options.reusedPr) {
      return { number: 10, html_url: "https://github.test/pull/10", reused: true };
    }
    this.externalCalls?.push("createPullRequest");
    this.createdPrCount += 1;
    return { number: 17, html_url: "https://github.test/pull/17", reused: false };
  }

  async mergePullRequest() {
    this.calls.push("mergePullRequest");
    return { merged: true, sha: "merge-sha-17" };
  }

  async closeIssue() {
    this.calls.push("closeIssue");
  }
}
