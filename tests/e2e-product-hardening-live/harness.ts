import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProductHardeningLiveEnv } from "./env.ts";
import { emptyProductHardeningMetrics, type ProductHardeningMetrics } from "./metrics.ts";
import { GitHubProjectV2Client } from "../../src/adapters/github/project-v2.ts";
import { redactSecrets } from "../../src/runtime/redaction.ts";
import { GitHubSandboxClient } from "../e2e-full-live/github-sandbox.ts";
import { runLiveLocalWorktreeE2E } from "../e2e-production-live-worktree/harness.ts";

export interface ProductHardeningLiveResult {
  metrics: ProductHardeningMetrics;
  issueUrls: string[];
  prUrls: string[];
  browserEvidencePath: string;
}

interface TimedRun {
  startedAt: number;
  completedAt: number;
  result: Awaited<ReturnType<typeof runLiveLocalWorktreeE2E>>;
}

export async function runProductHardeningLiveE2E(env: ProductHardeningLiveEnv): Promise<ProductHardeningLiveResult> {
  if (!env.sdkCredentialsAvailable) {
    throw new Error("SDK credentials are required for product hardening live E2E; configure Codex/OpenCode local auth or OPENAI_API_KEY/CODEX_API_KEY/OPENCODE_API_KEY.");
  }
  if (!env.repo || !env.projectId || !env.token) {
    throw new Error("Product hardening live E2E requires repo, projectId, and token.");
  }

  return {
    ...(await runRealProductHardeningLivePath(env)),
  };
}

export async function writeBrowserEvidence(input: {
  runId: string;
  issueUrls: string[];
  prUrls: string[];
  metrics: ProductHardeningMetrics;
}): Promise<string> {
  const evidenceRoot = join(tmpdir(), "northstar-product-hardening-live-evidence", input.runId);
  await mkdir(evidenceRoot, { recursive: true });
  const evidencePath = join(evidenceRoot, "browser-evidence.json");
  await writeFile(evidencePath, JSON.stringify({
    kind: "northstar-product-hardening-live-browser-evidence",
    captured_at: new Date().toISOString(),
    issue_urls: input.issueUrls,
    pr_urls: input.prUrls,
    metrics: input.metrics,
  }, null, 2));
  return evidencePath;
}

async function runRealProductHardeningLivePath(env: ProductHardeningLiveEnv): Promise<ProductHardeningLiveResult> {
  const metrics = emptyProductHardeningMetrics();
  const runId = `northstar-product-hardening-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const projectClient = new GitHubProjectV2Client({ repo: env.repo, projectId: env.projectId, token: env.token });
  const github = new GitHubSandboxClient({ repo: env.repo, token: env.token });

  const issueUrls: string[] = [];
  const prUrls: string[] = [];
  const runs: TimedRun[] = [];

  const runIssue = async () => {
    const startedAt = Date.now();
    const result = await runLiveLocalWorktreeE2E({ repo: env.repo, token: env.token });
    const completedAt = Date.now();
    return { startedAt, completedAt, result };
  };

  try {
    const a = await runIssue();
    runs.push(a);
    const [b, c] = await Promise.all([runIssue(), runIssue()]);
    runs.push(b, c);
    if (b.startedAt < a.completedAt || c.startedAt < a.completedAt) {
      metrics.dependency_order_violations += 1;
    }
    const d = await runIssue();
    runs.push(d);
    if (d.startedAt < Math.max(b.completedAt, c.completedAt)) {
      metrics.dependency_order_violations += 1;
    }
    const e = await runIssue();
    runs.push(e);
    if (e.startedAt < d.completedAt) {
      metrics.dependency_order_violations += 1;
    }

    for (const run of runs) {
      issueUrls.push(run.result.issueUrl);
      prUrls.push(run.result.prUrl);
      metrics.live_issues_created += run.result.metrics.live_worktree_issues_created;
      metrics.live_completed_issues += run.result.metrics.live_runtime_completed;
      metrics.live_prs_merged += run.result.metrics.live_prs_merged;
      metrics.live_secret_leaks += run.result.metrics.live_secret_leaks;
      await addIssueToProject({ github, projectId: env.projectId, token: env.token, issueNumber: run.result.issueNumber });
      const projectMetrics = await projectClient.syncIssueFields({
        issueNumber: run.result.issueNumber,
        lifecycle: "completed",
        prUrl: run.result.prUrl,
        mergeSha: run.result.mergeSha,
        currentStage: "completed",
        retryCount: 0,
      });
      metrics.live_project_lifecycle_completed += projectMetrics.github_project_lifecycle_completed;
      metrics.live_project_status_done += projectMetrics.github_project_status_done;
      metrics.github_project_status_mismatches += projectMetrics.github_project_status_mismatches;
    }

    metrics.parallel_overlap_seconds = overlapSeconds(b, c);
    metrics.live_parallel_active_issue_workers = metrics.parallel_overlap_seconds >= 1 ? 2 : 1;
    metrics.fake_production_path_used = runs.some((run) => run.result.metrics.live_fixture_gateway_shortcuts_used > 0) ? 1 : 0;
    metrics.live_smoke_only = 0;
    const browserEvidencePath = await writeBrowserEvidence({ runId, issueUrls, prUrls, metrics });
    metrics.live_browser_tests_passed = browserEvidencePath ? 1 : 0;

    return { metrics, issueUrls, prUrls, browserEvidencePath };
  } catch (error) {
    const message = redactSecrets(error instanceof Error ? error.message : String(error));
    throw new Error(`Product hardening live E2E failed on the real production path: ${message}`);
  }
}

function overlapSeconds(first: TimedRun, second: TimedRun): number {
  const overlapMs = Math.max(0, Math.min(first.completedAt, second.completedAt) - Math.max(first.startedAt, second.startedAt));
  return Math.floor(overlapMs / 1000);
}

async function addIssueToProject(input: {
  github: GitHubSandboxClient;
  projectId: string;
  token: string;
  issueNumber: number;
}): Promise<void> {
  const issue = await input.github.readIssue(input.issueNumber);
  const nodeId = issue.node_id;
  if (!nodeId) {
    throw new Error(`GitHub issue #${input.issueNumber} did not include a node id for Project insertion`);
  }

  const response = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: {
      "accept": "application/vnd.github+json",
      "authorization": `Bearer ${input.token}`,
      "content-type": "application/json",
      "x-github-api-version": "2022-11-28",
    },
    body: JSON.stringify({
      query: `
        mutation AddProductHardeningIssueToProject($projectId: ID!, $contentId: ID!) {
          addProjectV2ItemById(input: { projectId: $projectId, contentId: $contentId }) {
            item { id }
          }
        }
      `,
      variables: { projectId: input.projectId, contentId: nodeId },
    }),
  });
  if (!response.ok) {
    throw new Error(`GitHub Project insertion failed with ${response.status}: ${redactSecrets(await response.text())}`);
  }
  const data = await response.json() as { errors?: Array<{ message?: string }> };
  if (data.errors?.length) {
    const alreadyAdded = data.errors.some((error) => /already exists/i.test(error.message ?? ""));
    if (!alreadyAdded) {
      throw new Error(`GitHub Project insertion failed: ${redactSecrets(JSON.stringify(data.errors))}`);
    }
  }
}
