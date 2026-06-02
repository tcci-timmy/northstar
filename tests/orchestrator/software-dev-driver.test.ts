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
import { GitOperationError } from "../../src/adapters/git/executor.ts";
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
  assert.match(prompt, /Do not merge pull requests/);
  assert.match(prompt, /Do not close GitHub issues/);
  assert.match(prompt, /Do not change GitHub Project terminal fields/);
  assert.match(prompt, /Only Northstar's release stage may merge PRs or close issues/);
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

test("software-dev driver prepares before dispatch and runs implementation during artifact finalization", async () => {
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
  assert.equal(worker.implementationPrompt, "");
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
  assert.equal(child.child_run_id, "planned-root-1:child");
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
  assert.deepEqual(calls, ["prepare-worktree"]);

  await driver.finalizeWorkerArtifact({ ...domainContext({}), branch: prep.branch, changedFiles: ["fixture.json"] });

  assert.deepEqual(calls, ["prepare-worktree", "implementation-worker", "commit-push", "createPullRequest", "verification-worker"]);
});

test("software-dev release syncs dedicated base worktree after successful merge", async () => {
  const calls: string[] = [];
  const github = new RecordingGitHub({ calls });
  const driver = new SoftwareDevDomainDriver({
    repo: "owner/repo",
    kind: "codex",
    runId: "northstar-test",
    github,
    worker: new RecordingWorker(calls),
    host: new QueuedHostSessionBridge(),
    metrics: emptyMetrics(),
    worktree: {
      prepareIssueWorktree: async () => {
        calls.push("prepare-worktree");
        return { path: "/repo/.northstar/runtime/worktrees/issue-7-template-issue", branch: "northstar/issue-7-template-issue" };
      },
      commitAndPush: async () => {
        calls.push("commit-push");
      },
      syncBaseBranch: async () => {
        calls.push("sync-base-worktree");
        return { path: "/repo/.northstar/runtime/sync-worktrees/main", commitSha: "merge-sha-17" };
      },
    },
  });

  const prep = await driver.prepareStage(domainContext({}));
  const pr = await driver.finalizeWorkerArtifact({ ...domainContext({}), branch: prep.branch, changedFiles: ["fixture.json"] });
  const release = await driver.releaseVerifiedItem({ ...domainContext({}), releaseMetadata: { prNumber: pr.prNumber } });

  assert.equal(release.confirmed, true);
  assert.equal(release.mergeSha, "merge-sha-17");
  assert.deepEqual(github.calls.slice(-2), ["mergePullRequest", "closeIssue"]);
  assert.equal(calls.at(-1), "sync-base-worktree");
});

test("software-dev release reports recoverable sync worktree refresh failure after merge", async () => {
  const calls: string[] = [];
  const metrics = emptyMetrics();
  const driver = new SoftwareDevDomainDriver({
    repo: "owner/repo",
    kind: "codex",
    runId: "northstar-test",
    github: new RecordingGitHub({ calls }),
    worker: new RecordingWorker(calls),
    host: new QueuedHostSessionBridge(),
    metrics,
    worktree: {
      prepareIssueWorktree: async () => ({ path: "/repo/.northstar/runtime/worktrees/issue-7-template-issue", branch: "northstar/issue-7-template-issue" }),
      commitAndPush: async () => undefined,
      syncBaseBranch: async () => {
        throw Object.assign(new Error("sync worktree dirty; token sk_1234567890abcdef"), { code: "SYNC_WORKTREE_DIRTY" });
      },
    },
  });

  const prep = await driver.prepareStage(domainContext({}));
  const pr = await driver.finalizeWorkerArtifact({ ...domainContext({}), branch: prep.branch, changedFiles: ["fixture.json"] });
  const release = await driver.releaseVerifiedItem({ ...domainContext({}), releaseMetadata: { prNumber: pr.prNumber } });

  assert.equal(release.confirmed, true);
  assert.equal(release.mergeSha, "merge-sha-17");
  assert.deepEqual(release.syncWorktree, {
    status: "failed",
    expectedCommit: "merge-sha-17",
    code: "SYNC_WORKTREE_DIRTY",
    lastError: "SYNC_WORKTREE_DIRTY: sync worktree dirty; token [REDACTED]",
    retryable: true,
  });
  assert.equal(metrics.software_dev_retryable_effect_failures, 1);
});

test("software-dev release treats stale sync worktree head as recoverable refresh failure", async () => {
  const metrics = emptyMetrics();
  const driver = new SoftwareDevDomainDriver({
    repo: "owner/repo",
    kind: "codex",
    runId: "northstar-test",
    github: new RecordingGitHub(),
    worker: new RecordingWorker(),
    host: new QueuedHostSessionBridge(),
    metrics,
    worktree: {
      prepareIssueWorktree: async () => ({ path: "/repo/.northstar/runtime/worktrees/issue-7-template-issue", branch: "northstar/issue-7-template-issue" }),
      commitAndPush: async () => undefined,
      syncBaseBranch: async () => ({ path: "/repo/.northstar/runtime/sync-worktrees/main", commitSha: "stale-main" }),
    },
  });

  const prep = await driver.prepareStage(domainContext({}));
  const pr = await driver.finalizeWorkerArtifact({ ...domainContext({}), branch: prep.branch, changedFiles: ["fixture.json"] });
  const release = await driver.releaseVerifiedItem({ ...domainContext({}), releaseMetadata: { prNumber: pr.prNumber } });

  assert.equal(release.confirmed, true);
  assert.deepEqual(release.syncWorktree, {
    status: "failed",
    path: "/repo/.northstar/runtime/sync-worktrees/main",
    headCommit: "stale-main",
    expectedCommit: "merge-sha-17",
    code: "SYNC_WORKTREE_HEAD_MISMATCH",
    lastError: "sync worktree HEAD stale-main does not match merged main merge-sha-17",
    retryable: true,
  });
  assert.equal(metrics.software_dev_retryable_effect_failures, 1);
});

test("software-dev release reports skipped sync worktree refresh when no base sync adapter exists", async () => {
  const driver = new SoftwareDevDomainDriver({
    repo: "owner/repo",
    kind: "codex",
    runId: "northstar-test",
    github: new RecordingGitHub(),
    worker: new RecordingWorker(),
    host: new QueuedHostSessionBridge(),
    metrics: emptyMetrics(),
  });

  await driver.prepareStage(domainContext({}));
  const pr = await driver.finalizeWorkerArtifact({ ...domainContext({}), branch: "northstar-test-issue-7", changedFiles: ["fixture.json"] });
  const release = await driver.releaseVerifiedItem({ ...domainContext({}), releaseMetadata: { prNumber: pr.prNumber } });

  assert.deepEqual(release.syncWorktree, {
    status: "skipped",
    expectedCommit: "merge-sha-17",
  });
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

test("software-dev driver reports externally merged same-branch PR for duplicate dispatch guard", async () => {
  const github = new RecordingGitHub({ mergedPr: true });
  const driver = new SoftwareDevDomainDriver({
    repo: "owner/repo",
    kind: "codex",
    runId: "northstar-test",
    github,
    worker: new RecordingWorker(),
    host: new QueuedHostSessionBridge(),
    metrics: emptyMetrics(),
  });

  const completion = await driver.reconcileExternalCompletion(domainContext({
    runtimeContext: { branch: "northstar/issue-7-template-issue" },
  }));

  assert.deepEqual(completion, {
    completed: true,
    prNumber: 10,
    prUrl: "https://github.test/pull/10",
    branch: "northstar/issue-7-template-issue",
    commitSha: "head-sha-10",
    mergeSha: "merge-sha-10",
  });
  assert.deepEqual(github.calls, ["findMergedPullRequestForIssue"]);
  assert.equal(github.createdPrCount, 0);
});

test("software-dev driver requires browser verifier evidence for browser acceptance issues", async () => {
  const driver = new SoftwareDevDomainDriver({
    repo: "owner/repo",
    kind: "codex",
    runId: "northstar-browser",
    github: new RecordingGitHub(),
    worker: new BrowserAcceptanceWorker(false),
    host: new QueuedHostSessionBridge(),
    metrics: emptyMetrics(),
  });

  const context = domainContext({ issueBody: "Acceptance: verify the change in a browser before release." });
  const prepared = await driver.prepareStage(context);

  await assert.rejects(
    () => driver.finalizeWorkerArtifact({ ...context, branch: prepared.branch, changedFiles: ["fixture.json"] }),
    /ARTIFACT_BROWSER_EVIDENCE_REQUIRED/,
  );
});

test("software-dev driver accepts browser verifier evidence from runtime context", async () => {
  const driver = new SoftwareDevDomainDriver({
    repo: "owner/repo",
    kind: "codex",
    runId: "northstar-browser-runtime",
    github: new RecordingGitHub(),
    worker: new BrowserAcceptanceWorker(true),
    host: new QueuedHostSessionBridge(),
    metrics: emptyMetrics(),
  });

  const context = domainContext({
    runtimeContext: { browser_required: true },
  });
  const prepared = await driver.prepareStage(context);
  const pr = await driver.finalizeWorkerArtifact({ ...context, branch: prepared.branch, changedFiles: ["fixture.json"] });

  assert.equal(pr.prNumber, 17);
});

test("software-dev driver accepts browser verifier evidence from fenced json", async () => {
  const driver = new SoftwareDevDomainDriver({
    repo: "owner/repo",
    kind: "codex",
    runId: "northstar-browser-fenced",
    github: new RecordingGitHub(),
    worker: new BrowserAcceptanceWorker(true, { fenced: true }),
    host: new QueuedHostSessionBridge(),
    metrics: emptyMetrics(),
  });

  const context = domainContext({
    runtimeContext: { browser_required: true },
  });
  const prepared = await driver.prepareStage(context);
  const pr = await driver.finalizeWorkerArtifact({ ...context, branch: prepared.branch, changedFiles: ["fixture.json"] });

  assert.equal(pr.prNumber, 17);
});

test("software-dev driver normalizes browser verifier evidence missing canonical artifact fields", async () => {
  const driver = new SoftwareDevDomainDriver({
    repo: "owner/repo",
    kind: "codex",
    runId: "northstar-browser-normalized",
    github: new RecordingGitHub(),
    worker: new BrowserAcceptanceWorker(true, { omitArtifactKind: true }),
    host: new QueuedHostSessionBridge(),
    metrics: emptyMetrics(),
  });

  const context = domainContext({
    runtimeContext: { browser_required: true },
  });
  const prepared = await driver.prepareStage(context);
  const pr = await driver.finalizeWorkerArtifact({ ...context, branch: prepared.branch, changedFiles: ["fixture.json"] });

  assert.equal(pr.prNumber, 17);
});

test("software-dev driver normalizes browser verifier evidence with legacy artifact kind alias", async () => {
  const driver = new SoftwareDevDomainDriver({
    repo: "owner/repo",
    kind: "codex",
    runId: "northstar-browser-alias",
    github: new RecordingGitHub(),
    worker: new BrowserAcceptanceWorker(true, { artifactKind: "northstar_worker_result" }),
    host: new QueuedHostSessionBridge(),
    metrics: emptyMetrics(),
  });

  const context = domainContext({
    runtimeContext: { browser_required: true },
  });
  const prepared = await driver.prepareStage(context);
  const pr = await driver.finalizeWorkerArtifact({ ...context, branch: prepared.branch, changedFiles: ["fixture.json"] });

  assert.equal(pr.prNumber, 17);
});

test("software-dev driver normalizes browser verifier evidence with verifier_evidence artifact kind alias", async () => {
  const driver = new SoftwareDevDomainDriver({
    repo: "owner/repo",
    kind: "codex",
    runId: "northstar-browser-verifier-alias",
    github: new RecordingGitHub(),
    worker: new BrowserAcceptanceWorker(true, { artifactKind: "verifier_evidence" }),
    host: new QueuedHostSessionBridge(),
    metrics: emptyMetrics(),
  });

  const context = domainContext({
    runtimeContext: { browser_required: true },
  });
  const prepared = await driver.prepareStage(context);
  const pr = await driver.finalizeWorkerArtifact({ ...context, branch: prepared.branch, changedFiles: ["fixture.json"] });

  assert.equal(pr.prNumber, 17);
});

test("software-dev driver normalizes browser verifier evidence with verification artifact kind alias", async () => {
  const driver = new SoftwareDevDomainDriver({
    repo: "owner/repo",
    kind: "codex",
    runId: "northstar-browser-verification-alias",
    github: new RecordingGitHub(),
    worker: new BrowserAcceptanceWorker(true, { artifactKind: "verification" }),
    host: new QueuedHostSessionBridge(),
    metrics: emptyMetrics(),
  });

  const context = domainContext({
    runtimeContext: { browser_required: true },
  });
  const prepared = await driver.prepareStage(context);
  const pr = await driver.finalizeWorkerArtifact({ ...context, branch: prepared.branch, changedFiles: ["fixture.json"] });

  assert.equal(pr.prNumber, 17);
});

test("software-dev driver normalizes browser verifier evidence passed status alias", async () => {
  const driver = new SoftwareDevDomainDriver({
    repo: "owner/repo",
    kind: "codex",
    runId: "northstar-browser-status-alias",
    github: new RecordingGitHub(),
    worker: new BrowserAcceptanceWorker(true, { status: "passed" }),
    host: new QueuedHostSessionBridge(),
    metrics: emptyMetrics(),
  });

  const context = domainContext({
    runtimeContext: { browser_required: true },
  });
  const prepared = await driver.prepareStage(context);
  const pr = await driver.finalizeWorkerArtifact({ ...context, branch: prepared.branch, changedFiles: ["fixture.json"] });

  assert.equal(pr.prNumber, 17);
});

test("software-dev driver normalizes browser verifier evidence completed status alias", async () => {
  const driver = new SoftwareDevDomainDriver({
    repo: "owner/repo",
    kind: "codex",
    runId: "northstar-browser-completed-status",
    github: new RecordingGitHub(),
    worker: new BrowserAcceptanceWorker(true, { status: "completed" }),
    host: new QueuedHostSessionBridge(),
    metrics: emptyMetrics(),
  });

  const context = domainContext({
    runtimeContext: { browser_required: true },
  });
  const prepared = await driver.prepareStage(context);
  const pr = await driver.finalizeWorkerArtifact({ ...context, branch: prepared.branch, changedFiles: ["fixture.json"] });

  assert.equal(pr.prNumber, 17);
});

test("software-dev driver coerces verifier evidence PR number string to canonical number", async () => {
  const driver = new SoftwareDevDomainDriver({
    repo: "owner/repo",
    kind: "codex",
    runId: "northstar-browser-pr-number-string",
    github: new RecordingGitHub(),
    worker: new BrowserAcceptanceWorker(true, { prNumber: "17" }),
    host: new QueuedHostSessionBridge(),
    metrics: emptyMetrics(),
  });

  const context = domainContext({
    runtimeContext: { browser_required: true },
  });
  const prepared = await driver.prepareStage(context);
  const pr = await driver.finalizeWorkerArtifact({ ...context, branch: prepared.branch, changedFiles: ["fixture.json"] });

  assert.equal(pr.prNumber, 17);
});

test("software-dev driver fills missing verifier evidence envelope fields from context and PR metadata", async () => {
  const driver = new SoftwareDevDomainDriver({
    repo: "owner/repo",
    kind: "codex",
    runId: "northstar-browser-envelope-fill",
    github: new RecordingGitHub(),
    worker: new BrowserAcceptanceWorker(true, { omitEnvelopeFields: true, omitPacketFields: true }),
    host: new QueuedHostSessionBridge(),
    metrics: emptyMetrics(),
  });

  const context = domainContext({
    runtimeContext: { browser_required: true },
  });
  const prepared = await driver.prepareStage(context);
  const pr = await driver.finalizeWorkerArtifact({ ...context, branch: prepared.branch, changedFiles: ["fixture.json"] });

  assert.equal(pr.prNumber, 17);
});

test("software-dev driver requires browser evidence from runtime context text markers", async () => {
  const driver = new SoftwareDevDomainDriver({
    repo: "owner/repo",
    kind: "codex",
    runId: "northstar-browser-runtime-text",
    github: new RecordingGitHub(),
    worker: new BrowserAcceptanceWorker(false),
    host: new QueuedHostSessionBridge(),
    metrics: emptyMetrics(),
  });

  const context = domainContext({
    runtimeContext: { acceptance: "Browser acceptance required before release." },
  });
  const prepared = await driver.prepareStage(context);

  await assert.rejects(
    () => driver.finalizeWorkerArtifact({ ...context, branch: prepared.branch, changedFiles: ["fixture.json"] }),
    /ARTIFACT_BROWSER_EVIDENCE_REQUIRED/,
  );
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

test("software-dev driver reports redacted worktree commit failure details", async () => {
  const metrics = emptyMetrics();
  const driver = new SoftwareDevDomainDriver({
    repo: "owner/repo",
    kind: "codex",
    runId: "northstar-test",
    github: new RecordingGitHub(),
    worker: new RecordingWorker(),
    host: new QueuedHostSessionBridge(),
    metrics,
    worktree: {
      prepareIssueWorktree: async () => ({ path: "/repo/.northstar/runtime/worktrees/issue-7-template-issue", branch: "northstar/issue-7-template-issue" }),
      commitAndPush: async () => {
        throw new GitOperationError("WORKTREE_NO_CHANGES", "no changes; token sk_1234567890abcdef");
      },
    },
  });

  const prepared = await driver.prepareStage(domainContext({}));

  await assert.rejects(
    () => driver.finalizeWorkerArtifact({ ...domainContext({}), branch: prepared.branch, changedFiles: ["fixture.json"] }),
    (error) => error instanceof SoftwareDevRetryableError
      && /WORKTREE_NO_CHANGES/.test(error.message)
      && !/sk_1234567890abcdef/.test(error.message),
  );
  assert.equal(metrics.software_dev_retryable_effect_failures, 1);
});

test("software-dev release recovers merge conflict and reuses existing PR", async () => {
  const metrics = emptyMetrics();
  const github = new MergeConflictThenSuccessGitHub();
  const calls = github.calls;
  const driver = new SoftwareDevDomainDriver({
    repo: "owner/repo",
    kind: "codex",
    runId: "northstar-conflict",
    github,
    worker: new RecordingWorker(calls),
    host: new QueuedHostSessionBridge(),
    metrics,
    worktree: {
      prepareIssueWorktree: async () => ({ path: "/repo/.northstar/runtime/worktrees/issue-7-template-issue", branch: "northstar/issue-7-template-issue" }),
      commitAndPush: async (input) => {
        calls.push(`commit-push:${input.branch}`);
        return { commit_sha: "recovery-sha" };
      },
    },
  });

  const prep = await driver.prepareStage(domainContext({}));
  const pr = await driver.finalizeWorkerArtifact({ ...domainContext({}), branch: prep.branch, changedFiles: ["fixture.json"] });
  const release = await driver.releaseVerifiedItem({ ...domainContext({}), releaseMetadata: { prNumber: pr.prNumber } });

  assert.equal(release.confirmed, true);
  assert.equal(release.mergeSha, "merge-sha-after-recovery");
  assert.equal(metrics.merge_conflicts_detected, 1);
  assert.equal(metrics.merge_conflict_recovery_attempts, 1);
  assert.equal(metrics.merge_conflict_recovered_prs_merged, 1);
  assert.equal(metrics.merge_conflict_terminal_failures, 0);
  assert.equal(metrics.resume_duplicate_prs_created, 0);
  assert.equal(github.createdPrCount, 1);
  assert.equal(calls.filter((call) => call === "createOrReusePullRequest").length, 1);
  assert.equal(calls.filter((call) => call.startsWith("commit-push:northstar/issue-7-template-issue")).length, 2);
  assert.equal(calls.filter((call) => call === "verification-worker").length, 2);
});

test("software-dev merge conflict recovery initializes missing conflict metrics", async () => {
  const metrics = emptyMetricsWithoutConflictCounters();
  const github = new MergeConflictThenSuccessGitHub();
  const calls = github.calls;
  const driver = new SoftwareDevDomainDriver({
    repo: "owner/repo",
    kind: "codex",
    runId: "northstar-conflict-missing-metrics",
    github,
    worker: new RecordingWorker(calls),
    host: new QueuedHostSessionBridge(),
    metrics,
    worktree: {
      prepareIssueWorktree: async () => ({ path: "/repo/.northstar/runtime/worktrees/issue-7-template-issue", branch: "northstar/issue-7-template-issue" }),
      commitAndPush: async () => ({ commit_sha: "recovery-sha" }),
    },
  });

  const prep = await driver.prepareStage(domainContext({}));
  const pr = await driver.finalizeWorkerArtifact({ ...domainContext({}), branch: prep.branch, changedFiles: ["fixture.json"] });
  await driver.releaseVerifiedItem({ ...domainContext({}), releaseMetadata: { prNumber: pr.prNumber } });

  assert.equal(metrics.merge_conflicts_detected, 1);
  assert.equal(metrics.merge_conflict_recovery_attempts, 1);
  assert.equal(metrics.merge_conflict_recovered_prs_merged, 1);
  assert.equal(metrics.merge_conflict_terminal_failures, 0);
  assert.equal(metrics.resume_duplicate_prs_created, 0);
});

test("software-dev merge conflict cap returns quarantine recovery result without duplicate PR", async () => {
  const metrics = emptyMetrics({ maxRecoveryAttempts: 1 });
  const github = new AlwaysConflictGitHub();
  const driver = new SoftwareDevDomainDriver({
    repo: "owner/repo",
    kind: "codex",
    runId: "northstar-conflict-cap",
    github,
    worker: new RecordingWorker(),
    host: new QueuedHostSessionBridge(),
    metrics,
  });

  await driver.prepareStage(domainContext({}));
  const pr = await driver.finalizeWorkerArtifact({ ...domainContext({}), branch: "northstar-conflict-cap-issue-7", changedFiles: ["fixture.json"] });
  await assert.rejects(
    () => driver.releaseVerifiedItem({ ...domainContext({}), releaseMetadata: { prNumber: pr.prNumber } }),
    /merge conflict recovery cap exceeded.*operator action required/i,
  );

  assert.equal(metrics.merge_conflicts_detected, 2);
  assert.equal(metrics.merge_conflict_recovery_attempts, 1);
  assert.equal(metrics.merge_conflict_terminal_failures, 1);
  assert.equal(metrics.resume_duplicate_prs_created, 0);
  assert.equal(github.createdPrCount, 1);
});

test("software-dev non-conflict merge error remains retryable", async () => {
  const metrics = emptyMetrics();
  const driver = new SoftwareDevDomainDriver({
    repo: "owner/repo",
    kind: "codex",
    runId: "northstar-not-mergeable",
    github: new NonConflictMergeErrorGitHub(),
    worker: new RecordingWorker(),
    host: new QueuedHostSessionBridge(),
    metrics,
  });

  await driver.prepareStage(domainContext({}));
  const pr = await driver.finalizeWorkerArtifact({ ...domainContext({}), branch: "northstar-not-mergeable-issue-7", changedFiles: ["fixture.json"] });
  await assert.rejects(
    () => driver.releaseVerifiedItem({ ...domainContext({}), releaseMetadata: { prNumber: pr.prNumber } }),
    (error) => error instanceof SoftwareDevRetryableError && error.code === "SOFTWARE_DEV_RETRYABLE_EFFECT_FAILURE",
  );

  assert.equal(metrics.software_dev_retryable_effect_failures, 1);
  assert.equal(metrics.merge_conflicts_detected, 0);
  assert.equal(metrics.merge_conflict_recovery_attempts, 0);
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

test("software-dev driver passes role context and role timeout to implementation worker", async () => {
  const host = new QueuedHostSessionBridge();
  const seen: Array<{ roleName?: string; roleAgent?: string; timeoutMs?: number; worktree?: string }> = [];
  const driver = new SoftwareDevDomainDriver({
    repo: "owner/repo",
    kind: "pi",
    runId: "role-context",
    github: new RecordingGitHub(),
    worker: {
      async runImplementation(input) {
        seen.push({
          roleName: input.role_name,
          roleAgent: input.role?.agent,
          timeoutMs: input.timeout_ms,
          worktree: input.worktree_path,
        });
        return {
          root_session_id: "pi-root",
          child_run_id: "pi-child",
          session_id: "pi-session",
          final_response: "implemented",
          shell_fallbacks: 0,
          capability_report: {
            host: "pi",
            applied: ["model"],
            defaulted: ["agent"],
            unsupported: ["load_skills"],
          },
        };
      },
      async runVerification() {
        throw new Error("verification not needed for this test");
      },
    },
    host,
    metrics: emptyMetrics(),
    baseBranch: "main",
    worktree: {
      async prepareIssueWorktree() {
        return { path: "/repo/.northstar/runtime/worktrees/issue-42", branch: "northstar/42" };
      },
      async commitAndPush() {
        return { commit_sha: "commit-1" };
      },
    },
  });

  await driver.prepareStage(domainContext({
    roleName: "issue_worker",
    role: {
      run_mode: "background_child",
      agent: "build",
      model: "openai/gpt-5",
      load_skills: ["tdd"],
      timeout_seconds: 11,
    },
  }));
  const root = host.startRootSession({
    issue_id: "github:42",
    role_name: "issue_worker",
    role: {
      run_mode: "background_child",
      agent: "build",
      model: "openai/gpt-5",
      load_skills: ["tdd"],
      timeout_seconds: 11,
    },
  });
  const child = host.startBackgroundChild({
    issue_id: "github:42",
    lease_id: "lease-42",
    root_session_id: root.root_session_id,
    role_name: "issue_worker",
    role: {
      run_mode: "background_child",
      agent: "build",
      model: "openai/gpt-5",
      load_skills: ["tdd"],
      timeout_seconds: 11,
    },
  });

  assert.deepEqual(seen, [{
    roleName: "issue_worker",
    roleAgent: "build",
    timeoutMs: 11_000,
    worktree: "/repo/.northstar/runtime/worktrees/issue-42",
  }]);
  assert.deepEqual(child.capability_report?.unsupported, ["load_skills"]);
});

function domainContext(roleOverride: Record<string, unknown>): DomainDriverContext {
  const { issueBody, runtimeContext, roleName, role, ...roleDefinitionOverride } = roleOverride;
  return {
    issue: {
      id: "github:7",
      number: 7,
      title: "Template issue",
      body: typeof issueBody === "string" ? issueBody : "Body details",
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
      name: typeof roleName === "string" ? roleName : "issue_worker",
      definition: {
        run_mode: "background_child",
        agent: "build",
        load_skills: ["tdd"],
        timeout_seconds: 600,
        ...(typeof role === "object" && role ? role : {}),
        ...roleDefinitionOverride,
      },
    },
    runtimeContext: (runtimeContext as DomainDriverContext["runtimeContext"] | undefined) ?? {},
  };
}

function emptyMetrics(overrides: Record<string, unknown> = {}) {
  return {
    software_dev_branch_reuse_cases: 0,
    software_dev_retryable_effect_failures: 0,
    software_dev_malformed_artifacts_rejected: 0,
    software_dev_completed_reversals: 0,
    software_dev_driver_live_completed: 0,
    software_dev_driver_secret_leaks: 0,
    software_dev_driver_shell_fallbacks: 0,
    merge_conflicts_detected: 0,
    merge_conflict_recovery_attempts: 0,
    merge_conflict_recovered_prs_merged: 0,
    merge_conflict_terminal_failures: 0,
    resume_duplicate_prs_created: 0,
    maxRecoveryAttempts: 2,
    ...overrides,
  };
}

function emptyMetricsWithoutConflictCounters() {
  return {
    software_dev_branch_reuse_cases: 0,
    software_dev_retryable_effect_failures: 0,
    software_dev_malformed_artifacts_rejected: 0,
    software_dev_completed_reversals: 0,
    software_dev_driver_live_completed: 0,
    software_dev_driver_secret_leaks: 0,
    software_dev_driver_shell_fallbacks: 0,
    maxRecoveryAttempts: 2,
  } as unknown as ReturnType<typeof emptyMetrics>;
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

class BrowserAcceptanceWorker extends RecordingWorker {
  private readonly includeBrowserEvidence: boolean;
  private readonly fenced: boolean;
  private readonly omitArtifactKind: boolean;
  private readonly artifactKind: string;
  private readonly status: string;
  private readonly omitEnvelopeFields: boolean;
  private readonly omitPacketFields: boolean;
  private readonly prNumber: unknown;

  constructor(includeBrowserEvidence: boolean, options: { fenced?: boolean; omitArtifactKind?: boolean; artifactKind?: string; status?: string; omitEnvelopeFields?: boolean; omitPacketFields?: boolean; prNumber?: unknown } = {}) {
    super();
    this.includeBrowserEvidence = includeBrowserEvidence;
    this.fenced = options.fenced === true;
    this.omitArtifactKind = options.omitArtifactKind === true;
    this.artifactKind = options.artifactKind ?? "evidence_packet";
    this.status = options.status ?? "pass";
    this.omitEnvelopeFields = options.omitEnvelopeFields === true;
    this.omitPacketFields = options.omitPacketFields === true;
    this.prNumber = options.prNumber ?? 17;
  }

  override async runVerification() {
    const artifact = {
      schema_version: "1.0",
      ...(this.omitArtifactKind ? {} : { artifact_kind: this.artifactKind }),
      issue_number: 7,
      role: "pr_verifier",
      status: this.status,
      ...(this.omitEnvelopeFields ? {} : {
        observed_at: "2026-05-29T04:00:00.000Z",
        summary: "verified",
        retryable: false,
      }),
      ...(this.omitPacketFields ? {} : {
        pr_number: this.prNumber,
        base_branch: "main",
        gate_results: [{ name: "npm test", status: "pass" }],
        verifier: { session_id: "verifier-1" },
      }),
      ...(this.includeBrowserEvidence
        ? { browser_evidence: { ran: true, tests_passed: 2, screenshots: ["evidence/browser.png"] } }
        : {}),
    };
    return {
      root_session_id: "root-verification-1",
      child_run_id: "child-verification-1",
      session_id: "session-verification-1",
      final_response: this.fenced
        ? `Browser verification completed.\n\n\`\`\`json\n${JSON.stringify(artifact)}\n\`\`\``
        : JSON.stringify(artifact),
      shell_fallbacks: 0 as const,
    };
  }
}

class RecordingGitHub {
  readonly calls: string[] = [];
  createdBranch = "";
  createdPrCount = 0;
  private readonly externalCalls?: string[];
  private readonly options: { createBranchError?: Error; calls?: string[]; reusedPr?: boolean; mergedPr?: boolean };

  constructor(options: { createBranchError?: Error; calls?: string[]; reusedPr?: boolean; mergedPr?: boolean } = {}) {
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

  async findMergedPullRequestForIssue() {
    this.calls.push("findMergedPullRequestForIssue");
    if (!this.options.mergedPr) return undefined;
    return {
      number: 10,
      html_url: "https://github.test/pull/10",
      merge_commit_sha: "merge-sha-10",
      head_sha: "head-sha-10",
    };
  }
}

class MergeConflictThenSuccessGitHub extends RecordingGitHub {
  private releaseAttempts = 0;

  override async mergePullRequest() {
    this.calls.push("mergePullRequest");
    this.releaseAttempts += 1;
    if (this.releaseAttempts === 1) {
      throw Object.assign(new Error("Merge conflict"), { code: "PR_MERGE_CONFLICT" });
    }
    return { merged: true, sha: "merge-sha-after-recovery" };
  }
}

class AlwaysConflictGitHub extends RecordingGitHub {
  override async mergePullRequest() {
    this.calls.push("mergePullRequest");
    throw Object.assign(new Error("Merge conflict"), { code: "PR_MERGE_CONFLICT" });
  }
}

class NonConflictMergeErrorGitHub extends RecordingGitHub {
  override async mergePullRequest() {
    this.calls.push("mergePullRequest");
    throw Object.assign(new Error("Not mergeable yet"), { code: "PR_NOT_MERGEABLE_YET" });
  }
}
