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

test("software-dev prompt includes canonical verifier artifact schema and allowed values", () => {
  const prompt = buildSoftwareDevPrompt({
    context: { ...domainContext({}), stage: { name: "verification" } },
    worktreePath: "/tmp/northstar/worktrees/issue-7",
    branch: "northstar/7-verifier-contract",
    expectedArtifactFields: ["schema_version", "artifact_kind", "issue_number", "role", "status", "pr_number", "evidence", "browser_evidence"],
    artifactMetadata: { prNumber: 17, baseBranch: "main" },
  });

  assert.match(prompt, /Final response contract:/);
  assert.match(prompt, /Return exactly one JSON object as the final response/);
  assert.match(prompt, /"artifact_kind": "evidence_packet"/);
  assert.match(prompt, /Expected artifact fields: .*gate_results.*verifier.*browser_required.*browser_evidence/);
  assert.match(prompt, /Allowed status values: pass, blocked, failed_retryable, failed_terminal/);
  assert.match(prompt, /"browser_required": true/);
  assert.match(prompt, /"issue_number": 7/);
  assert.match(prompt, /"pr_number": 17/);
  assert.match(prompt, /"tests_passed": 1/);
  assert.match(prompt, /Do not set required numeric fields to null or strings/);
  assert.doesNotMatch(prompt, /ready_to_release|verification artifact kind alias/i);
});

test("software-dev prompt includes canonical issue worker artifact schema and allowed values", () => {
  const prompt = buildSoftwareDevPrompt({
    context: domainContext({}),
    worktreePath: "/tmp/northstar/worktrees/issue-7",
    branch: "northstar/7-worker-contract",
    expectedArtifactFields: ["branch", "commit_sha", "changed_files"],
  });

  assert.match(prompt, /Final response contract:/);
  assert.match(prompt, /Return exactly one JSON object as the final response/);
  assert.match(prompt, /"artifact_kind": "worker_result"/);
  assert.match(prompt, /Expected artifact fields: .*commands_run.*test_summary.*self_check_summary/);
  assert.match(prompt, /"issue_number": 7/);
  assert.match(prompt, /"branch": "northstar\/7-worker-contract"/);
  assert.match(prompt, /Allowed status values: success, blocked, failed_retryable, failed_terminal/);
  assert.match(prompt, /"changed_files": \[/);
  assert.match(prompt, /"commands_run": \[/);
  assert.match(prompt, /"self_check_summary": "implementation verified"/);
});

test("software-dev prompt includes canonical release artifact schema and allowed values", () => {
  const prompt = buildSoftwareDevPrompt({
    context: { ...domainContext({}), stage: { name: "release" } },
    worktreePath: "/tmp/northstar/worktrees/issue-7",
    branch: "northstar/7-release-contract",
    expectedArtifactFields: ["schema_version", "artifact_kind", "issue_number", "role", "status", "pr_number", "merge_status", "merged_sha"],
    artifactMetadata: { prNumber: 55 },
  });

  assert.match(prompt, /Final response contract:/);
  assert.match(prompt, /Return exactly one JSON object as the final response/);
  assert.match(prompt, /"artifact_kind": "release_result"/);
  assert.match(prompt, /Expected artifact fields: .*merge_status.*merged_sha/);
  assert.match(prompt, /"issue_number": 7/);
  assert.match(prompt, /"pr_number": 55/);
  assert.match(prompt, /Allowed status values: success, blocked, failed_retryable, failed_terminal/);
  assert.match(prompt, /"merge_status": "merged"/);
  assert.match(prompt, /"merged_sha": "0000000000000000000000000000000000000000"/);
});

test("software-dev prompt includes sanitized retry context from runtime state", () => {
  const prompt = buildSoftwareDevPrompt({
    context: domainContext({
      runtimeContext: {
        last_error: "ARTIFACT_FIELD_TYPE at pr_number: token sk-1234567890abcdef",
        retry_count: 2,
        blocked_by: ["github:39"],
        pr: {
          prNumber: 41,
          prUrl: "https://github.test/pull/41",
          branch: "northstar/issue-39-browser-evidence",
          commitSha: "head-sha-41",
        },
      },
    }),
    worktreePath: "/tmp/northstar/worktrees/issue-39",
    branch: "northstar/issue-39-browser-evidence",
    expectedArtifactFields: ["branch", "commit_sha", "changed_files"],
  });

  assert.match(prompt, /Retry\/recovery context:/);
  assert.match(prompt, /Previous failure: ARTIFACT_FIELD_TYPE at pr_number: token \[REDACTED\]/);
  assert.match(prompt, /Retry count: 2/);
  assert.match(prompt, /Blocked by: github:39/);
  assert.match(prompt, /Existing PR: #41 https:\/\/github\.test\/pull\/41/);
  assert.doesNotMatch(prompt, /sk-1234567890abcdef/);
});

test("software-dev verifier recovery prompt includes prior rejection reason and PR metadata", async () => {
  const worker = new RecordingWorker();
  const driver = new SoftwareDevDomainDriver({
    repo: "owner/repo",
    kind: "codex",
    runId: "northstar-verifier-retry",
    github: new RecordingGitHub(),
    worker,
    host: new QueuedHostSessionBridge(),
    metrics: emptyMetrics(),
  });

  await driver.recoverVerifierArtifact({
    ...domainContext({
      runtimeContext: {
        last_error: "ARTIFACT_MISSING_FIELD at artifact_kind",
        retry_count: 1,
      },
    }),
    stage: { name: "verification" },
    role: {
      name: "pr_verifier",
      definition: domainContext({}).role.definition,
    },
    pullRequest: {
      prNumber: 41,
      prUrl: "https://github.test/pull/41",
      branch: "northstar/issue-39-browser-evidence",
      commitSha: "head-sha-41",
    },
  });

  assert.match(worker.verificationPrompt, /Retry\/recovery context:/);
  assert.match(worker.verificationPrompt, /Previous failure: ARTIFACT_MISSING_FIELD at artifact_kind/);
  assert.match(worker.verificationPrompt, /Retry count: 1/);
  assert.match(worker.verificationPrompt, /Existing PR: #41 https:\/\/github\.test\/pull\/41/);
  assert.match(worker.verificationPrompt, /Return a structured verifier evidence artifact/);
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

test("queued host bridge reports missing liveness for unknown sessions", () => {
  const host = new QueuedHostSessionBridge();

  assert.equal(host.readRootStatus("unknown-root").status, "missing");
  assert.equal(host.readChildStatus("unknown-child").status, "missing");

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

  assert.equal(host.readRootStatus(root.root_session_id).status, "live");
  assert.equal(host.readChildStatus(child.child_run_id).status, "running");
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

test("software-dev driver returns canonical worker and verifier artifacts from worker responses", async () => {
  const driver = new SoftwareDevDomainDriver({
    repo: "owner/repo",
    kind: "codex",
    runId: "northstar-test",
    github: new RecordingGitHub(),
    worker: new RecordingWorker(),
    host: new QueuedHostSessionBridge(),
    metrics: emptyMetrics(),
    baseBranch: "main",
    worktree: {
      prepareIssueWorktree: async () => ({ path: "/repo/.northstar/runtime/worktrees/issue-7-template-issue", branch: "northstar/issue-7-template-issue" }),
      commitAndPush: async () => ({ commit_sha: "commit-from-worktree" }),
    },
  });

  const prepared = await driver.prepareStage(domainContext({}));
  const pr = await driver.finalizeWorkerArtifact({ ...domainContext({}), branch: prepared.branch, changedFiles: ["fixture.json"] });

  assert.equal(pr.workerArtifact?.artifact_kind, "worker_result");
  assert.equal(pr.workerArtifact?.commit_sha, "commit-from-worktree");
  assert.deepEqual(pr.workerArtifact?.changed_files, ["src/example.ts"]);
  assert.equal(pr.verifierArtifact?.artifact_kind, "evidence_packet");
  assert.equal(pr.verifierArtifact?.pr_number, 17);
});

test("software-dev driver rejects implementation artifact for a different issue", async () => {
  const metrics = emptyMetrics();
  const driver = new SoftwareDevDomainDriver({
    repo: "owner/repo",
    kind: "codex",
    runId: "northstar-test",
    github: new RecordingGitHub(),
    worker: new MismatchedIssueImplementationWorker(),
    host: new QueuedHostSessionBridge(),
    metrics,
  });

  const prepared = await driver.prepareStage(domainContext({}));

  await assert.rejects(
    () => driver.finalizeWorkerArtifact({ ...domainContext({}), branch: prepared.branch, changedFiles: ["fixture.json"] }),
    /ARTIFACT_BINDING_MISMATCH at issue_number/,
  );
  assert.equal(metrics.software_dev_malformed_artifacts_rejected, 1);
});

test("software-dev driver rejects non-json implementation artifact output", async () => {
  const metrics = emptyMetrics();
  const driver = new SoftwareDevDomainDriver({
    repo: "owner/repo",
    kind: "codex",
    runId: "northstar-test",
    github: new RecordingGitHub(),
    worker: new NonJsonImplementationWorker(),
    host: new QueuedHostSessionBridge(),
    metrics,
  });

  const prepared = await driver.prepareStage(domainContext({}));

  await assert.rejects(
    () => driver.finalizeWorkerArtifact({ ...domainContext({}), branch: prepared.branch, changedFiles: ["fixture.json"] }),
    /implementation worker must return a canonical JSON artifact/,
  );
  assert.equal(metrics.software_dev_malformed_artifacts_rejected, 1);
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

test("software-dev driver rejects fenced verifier json because final response must be canonical json", async () => {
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

  await assert.rejects(
    () => driver.finalizeWorkerArtifact({ ...context, branch: prepared.branch, changedFiles: ["fixture.json"] }),
    /verification worker must return a canonical JSON artifact/,
  );
});

test("software-dev driver rejects verifier evidence missing canonical artifact fields", async () => {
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

  await assert.rejects(
    () => driver.finalizeWorkerArtifact({ ...context, branch: prepared.branch, changedFiles: ["fixture.json"] }),
    /ARTIFACT_MISSING_FIELD at artifact_kind/,
  );
});

test("software-dev driver rejects verifier evidence with legacy artifact kind alias", async () => {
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

  await assert.rejects(
    () => driver.finalizeWorkerArtifact({ ...context, branch: prepared.branch, changedFiles: ["fixture.json"] }),
    /ARTIFACT_UNKNOWN_KIND at artifact_kind/,
  );
});

test("software-dev driver rejects verifier evidence with verifier_evidence artifact kind alias", async () => {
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

  await assert.rejects(
    () => driver.finalizeWorkerArtifact({ ...context, branch: prepared.branch, changedFiles: ["fixture.json"] }),
    /ARTIFACT_UNKNOWN_KIND at artifact_kind/,
  );
});

test("software-dev driver rejects verifier evidence with verification artifact kind alias", async () => {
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

  await assert.rejects(
    () => driver.finalizeWorkerArtifact({ ...context, branch: prepared.branch, changedFiles: ["fixture.json"] }),
    /ARTIFACT_UNKNOWN_KIND at artifact_kind/,
  );
});

test("software-dev driver rejects verifier evidence passed status alias", async () => {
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

  await assert.rejects(
    () => driver.finalizeWorkerArtifact({ ...context, branch: prepared.branch, changedFiles: ["fixture.json"] }),
    /ARTIFACT_FIELD_TYPE at status/,
  );
});

test("software-dev driver rejects verifier evidence completed status alias", async () => {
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

  await assert.rejects(
    () => driver.finalizeWorkerArtifact({ ...context, branch: prepared.branch, changedFiles: ["fixture.json"] }),
    /ARTIFACT_FIELD_TYPE at status/,
  );
});

test("software-dev driver rejects verifier evidence PR number string", async () => {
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

  await assert.rejects(
    () => driver.finalizeWorkerArtifact({ ...context, branch: prepared.branch, changedFiles: ["fixture.json"] }),
    /ARTIFACT_FIELD_TYPE at pr_number/,
  );
});

test("software-dev driver rejects verifier evidence for a different PR", async () => {
  const metrics = emptyMetrics();
  const driver = new SoftwareDevDomainDriver({
    repo: "owner/repo",
    kind: "codex",
    runId: "northstar-browser-pr-number-mismatch",
    github: new RecordingGitHub(),
    worker: new BrowserAcceptanceWorker(true, { prNumber: 99 }),
    host: new QueuedHostSessionBridge(),
    metrics,
  });

  const context = domainContext({
    runtimeContext: { browser_required: true },
  });
  const prepared = await driver.prepareStage(context);

  await assert.rejects(
    () => driver.finalizeWorkerArtifact({ ...context, branch: prepared.branch, changedFiles: ["fixture.json"] }),
    /ARTIFACT_BINDING_MISMATCH at pr_number/,
  );
  assert.equal(metrics.software_dev_malformed_artifacts_rejected, 1);
});

test("software-dev driver rejects verifier evidence missing envelope fields", async () => {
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

  await assert.rejects(
    () => driver.finalizeWorkerArtifact({ ...context, branch: prepared.branch, changedFiles: ["fixture.json"] }),
    /ARTIFACT_MISSING_FIELD at observed_at/,
  );
});

test("software-dev driver rejects prose-prefixed browser verifier evidence json", async () => {
  const driver = new SoftwareDevDomainDriver({
    repo: "owner/repo",
    kind: "codex",
    runId: "northstar-browser-prose-json",
    github: new RecordingGitHub(),
    worker: new BrowserAcceptanceWorker(true, {
      artifactKind: "northstar-browser-acceptance",
      status: "ready_to_release",
      schemaVersion: 1,
      prNumber: null,
      prosePrefix: "已完成。這個分支已補齊 browser-based 驗證。\n\n",
      nestedBrowserEvidence: true,
    }),
    host: new QueuedHostSessionBridge(),
    metrics: emptyMetrics(),
  });

  const context = domainContext({
    runtimeContext: { browser_required: true },
  });
  const prepared = await driver.prepareStage(context);

  await assert.rejects(
    () => driver.finalizeWorkerArtifact({ ...context, branch: prepared.branch, changedFiles: ["fixture.json"] }),
    /verification worker must return a canonical JSON artifact/,
  );
});

test("software-dev driver rejects browser evidence split across evidence result and screenshot packet", async () => {
  const driver = new SoftwareDevDomainDriver({
    repo: "owner/repo",
    kind: "codex",
    runId: "northstar-browser-split-evidence",
    github: new RecordingGitHub(),
    worker: new BrowserAcceptanceWorker(true, {
      artifactKind: "verification",
      status: "passed",
      prNumber: null,
      resultBrowserEvidence: true,
    }),
    host: new QueuedHostSessionBridge(),
    metrics: emptyMetrics(),
  });

  const context = domainContext({
    runtimeContext: { browser_required: true },
  });
  const prepared = await driver.prepareStage(context);

  await assert.rejects(
    () => driver.finalizeWorkerArtifact({ ...context, branch: prepared.branch, changedFiles: ["fixture.json"] }),
    /ARTIFACT_UNKNOWN_KIND at artifact_kind/,
  );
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
  assert.throws(() => validateWorkerOutput("codex", "implementation", "token sk-test-secret-value-123456", metrics), /secret-shaped/);
  assert.equal(metrics.software_dev_malformed_artifacts_rejected, 2);
});

test("software-dev worker output secret detector ignores task slug text", () => {
  const metrics = emptyMetrics();
  validateWorkerOutput("pi", "implementation", JSON.stringify({ branch: "northstar/issue-69-task-1-add-completion-workflow" }), metrics);
  assert.equal(metrics.software_dev_malformed_artifacts_rejected, 0);
  assert.equal(metrics.software_dev_driver_secret_leaks, 0);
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
  const release = await driver.releaseVerifiedItem({ ...domainContext({}), releaseMetadata: pr });

  assert.equal(release.confirmed, true);
  assert.equal(release.mergeSha, "merge-sha-after-recovery");
  assert.equal(release.prNumber, 17);
  assert.equal(release.prUrl, "https://github.test/pull/17");
  assert.equal(release.branch, "northstar/issue-7-template-issue");
  assert.equal(release.commitSha, "recovery-sha");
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

test("software-dev merge conflict recovery rejects non-json implementation artifact", async () => {
  const metrics = emptyMetrics();
  const github = new MergeConflictThenSuccessGitHub();
  const driver = new SoftwareDevDomainDriver({
    repo: "owner/repo",
    kind: "codex",
    runId: "northstar-conflict-artifact",
    github,
    worker: new NonJsonConflictRecoveryWorker(),
    host: new QueuedHostSessionBridge(),
    metrics,
    worktree: {
      prepareIssueWorktree: async () => ({ path: "/repo/.northstar/runtime/worktrees/issue-7-template-issue", branch: "northstar/issue-7-template-issue" }),
      commitAndPush: async () => ({ commit_sha: "recovery-sha" }),
    },
  });

  const prep = await driver.prepareStage(domainContext({}));
  const pr = await driver.finalizeWorkerArtifact({ ...domainContext({}), branch: prep.branch, changedFiles: ["fixture.json"] });

  await assert.rejects(
    () => driver.releaseVerifiedItem({ ...domainContext({}), releaseMetadata: pr }),
    /implementation worker must return a canonical JSON artifact/,
  );
  assert.equal(metrics.merge_conflicts_detected, 1);
  assert.equal(metrics.merge_conflict_recovery_attempts, 1);
  assert.equal(metrics.software_dev_malformed_artifacts_rejected, 1);
});

test("software-dev merge conflict recovery prompt includes conflict cause and attempt budget", async () => {
  const metrics = emptyMetrics();
  const github = new MergeConflictThenSuccessGitHub();
  const worker = new RecordingWorker(github.calls);
  const driver = new SoftwareDevDomainDriver({
    repo: "owner/repo",
    kind: "codex",
    runId: "northstar-conflict-context",
    github,
    worker,
    host: new QueuedHostSessionBridge(),
    metrics,
    worktree: {
      prepareIssueWorktree: async () => ({ path: "/repo/.northstar/runtime/worktrees/issue-7-template-issue", branch: "northstar/issue-7-template-issue" }),
      commitAndPush: async () => ({ commit_sha: "recovery-sha" }),
    },
  });

  const prep = await driver.prepareStage(domainContext({
    runtimeContext: {
      retry_count: 3,
      last_error: "previous verifier failure",
    },
  }));
  const pr = await driver.finalizeWorkerArtifact({ ...domainContext({}), branch: prep.branch, changedFiles: ["fixture.json"] });
  await driver.releaseVerifiedItem({ ...domainContext({}), releaseMetadata: { prNumber: pr.prNumber } });

  assert.match(worker.implementationPrompt, /Retry\/recovery context:/);
  assert.match(worker.implementationPrompt, /Recovery reason: PR_MERGE_CONFLICT: Merge conflict/);
  assert.match(worker.implementationPrompt, /Recovery attempt: 1 of 2/);
  assert.match(worker.implementationPrompt, /Existing PR: #17/);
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
          final_response: JSON.stringify({
            schema_version: "1.0",
            artifact_kind: "worker_result",
            issue_number: 7,
            role: "issue_worker",
            status: "success",
            observed_at: "2026-05-29T04:00:00.000Z",
            summary: "implemented",
            retryable: false,
            branch: "northstar/42",
            base_branch: "main",
            commit_sha: "commit-1",
            changed_files: ["fixture.json"],
            commands_run: [{ command: "npm test", status: "passed" }],
            test_summary: { passed: 1, failed: 0 },
            self_check_summary: "implementation verified",
          }),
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
        return {
          root_session_id: "pi-verifier-root",
          child_run_id: "pi-verifier-child",
          session_id: "pi-verifier-session",
          final_response: JSON.stringify({
            schema_version: "1.0",
            artifact_kind: "evidence_packet",
            issue_number: 7,
            role: "pr_verifier",
            status: "pass",
            observed_at: "2026-05-29T04:00:00.000Z",
            summary: "verified",
            retryable: false,
            pr_number: 17,
            base_branch: "main",
            gate_results: [{ name: "npm test", status: "pass" }],
            verifier: { session_id: "pi-verifier-session" },
          }),
          shell_fallbacks: 0,
        };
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

  const context = domainContext({
    roleName: "issue_worker",
    role: {
      run_mode: "background_child",
      agent: "build",
      model: "openai/gpt-5",
      load_skills: ["tdd"],
      timeout_seconds: 11,
    },
  });
  const prepared = await driver.prepareStage(context);
  await driver.finalizeWorkerArtifact({ ...context, branch: prepared.branch, changedFiles: ["fixture.json"] });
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
  verificationPrompt = "";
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
      final_response: JSON.stringify({
        schema_version: "1.0",
        artifact_kind: "worker_result",
        issue_number: 7,
        role: "issue_worker",
        status: "success",
        observed_at: "2026-05-29T04:00:00.000Z",
        summary: "implementation complete",
        retryable: false,
        branch: "northstar/issue-7-template-issue",
        base_branch: "main",
        commit_sha: "worker-reported-sha",
        changed_files: ["src/example.ts"],
        commands_run: [{ command: "npm test", status: "passed" }],
        test_summary: { passed: 1, failed: 0 },
        self_check_summary: "implementation verified",
      }),
      shell_fallbacks: 0 as const,
    };
  }

  async runVerification(input: { prompt: string; pr_number?: number }) {
    this.calls?.push("verification-worker");
    this.verificationPrompt = input.prompt;
    return {
      root_session_id: "root-verification-1",
      child_run_id: "child-verification-1",
      session_id: "session-verification-1",
      final_response: JSON.stringify({
        schema_version: "1.0",
        artifact_kind: "evidence_packet",
        issue_number: 7,
        role: "pr_verifier",
        status: "pass",
        observed_at: "2026-05-29T04:00:00.000Z",
        summary: "verification passed",
        retryable: false,
        pr_number: input.pr_number ?? 17,
        base_branch: "main",
        gate_results: [{ name: "npm test", status: "pass" }],
        verifier: { session_id: "verifier-1" },
      }),
      shell_fallbacks: 0 as const,
    };
  }
}

class NonJsonImplementationWorker extends RecordingWorker {
  override async runImplementation() {
    return {
      root_session_id: "root-implementation-1",
      child_run_id: "child-implementation-1",
      session_id: "session-implementation-1",
      final_response: "implementation complete",
      shell_fallbacks: 0 as const,
    };
  }
}

class MismatchedIssueImplementationWorker extends RecordingWorker {
  override async runImplementation() {
    const result = await super.runImplementation({ prompt: "" });
    const artifact = JSON.parse(result.final_response) as Record<string, unknown>;
    artifact.issue_number = 99;
    return {
      ...result,
      final_response: JSON.stringify(artifact),
    };
  }
}

class NonJsonConflictRecoveryWorker extends RecordingWorker {
  private implementationCalls = 0;

  override async runImplementation(input: { prompt: string }) {
    this.implementationCalls += 1;
    if (this.implementationCalls === 1) return await super.runImplementation(input);
    return {
      root_session_id: "root-conflict-recovery",
      child_run_id: "child-conflict-recovery",
      session_id: "session-conflict-recovery",
      final_response: "conflict fixed",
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
  private readonly schemaVersion: unknown;
  private readonly omitEnvelopeFields: boolean;
  private readonly omitPacketFields: boolean;
  private readonly prNumber: unknown;
  private readonly prosePrefix: string;
  private readonly nestedBrowserEvidence: boolean;
  private readonly resultBrowserEvidence: boolean;

  constructor(includeBrowserEvidence: boolean, options: { fenced?: boolean; omitArtifactKind?: boolean; artifactKind?: string; status?: string; schemaVersion?: unknown; omitEnvelopeFields?: boolean; omitPacketFields?: boolean; prNumber?: unknown; prosePrefix?: string; nestedBrowserEvidence?: boolean; resultBrowserEvidence?: boolean } = {}) {
    super();
    this.includeBrowserEvidence = includeBrowserEvidence;
    this.fenced = options.fenced === true;
    this.omitArtifactKind = options.omitArtifactKind === true;
    this.artifactKind = options.artifactKind ?? "evidence_packet";
    this.status = options.status ?? "pass";
    this.schemaVersion = options.schemaVersion ?? "1.0";
    this.omitEnvelopeFields = options.omitEnvelopeFields === true;
    this.omitPacketFields = options.omitPacketFields === true;
    this.prNumber = options.prNumber ?? 17;
    this.prosePrefix = options.prosePrefix ?? "";
    this.nestedBrowserEvidence = options.nestedBrowserEvidence === true;
    this.resultBrowserEvidence = options.resultBrowserEvidence === true;
  }

  override async runVerification() {
    const browserEvidence = { ran: true, tests_passed: 2, screenshots: ["evidence/browser.png"] };
    const artifact = {
      schema_version: this.schemaVersion,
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
        ? this.resultBrowserEvidence
          ? {
            evidence: {
              result: {
                browser_required: true,
                tests_passed: 62,
                dom_assertions: 62,
              },
            },
            browser_evidence: {
              screenshot: "/tmp/northstar-browser.png",
              status: "captured",
            },
          }
          : this.nestedBrowserEvidence
          ? { evidence: { browser_required: true, browser_evidence: browserEvidence }, browser_evidence: browserEvidence }
          : { browser_evidence: browserEvidence }
        : {}),
    };
    const json = JSON.stringify(artifact);
    return {
      root_session_id: "root-verification-1",
      child_run_id: "child-verification-1",
      session_id: "session-verification-1",
      final_response: this.fenced
        ? `Browser verification completed.\n\n\`\`\`json\n${json}\n\`\`\``
        : `${this.prosePrefix}${json}`,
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
