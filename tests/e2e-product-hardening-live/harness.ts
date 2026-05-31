import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, chmod, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { ProductHardeningLiveEnv } from "./env.ts";
import {
  emptyProductHardeningMetrics,
  finalizeProductHardeningMetrics,
  type ProductHardeningMetrics,
} from "./metrics.ts";
import { SqliteControlPlaneStore } from "../../src/runtime/store.ts";
import { redactSecrets } from "../../src/runtime/redaction.ts";
import { GitHubSandboxClient, type SandboxIssue } from "../e2e-full-live/github-sandbox.ts";

export interface ProductHardeningLiveResult {
  metrics: ProductHardeningMetrics;
  issueUrls: string[];
  prUrls: string[];
  browserEvidencePath: string;
}

export interface ProductHardeningIssuePlanItem {
  key: "A" | "B" | "C" | "D" | "E";
  dependsOn: Array<"A" | "B" | "C" | "D" | "E">;
  consumerRunId: string;
  outputFile: string;
  expectedContent: string;
}

interface CreatedPlanIssue extends ProductHardeningIssuePlanItem {
  issueNumber: number;
  issueUrl: string;
}

interface CommandResult {
  command: string;
  args: string[];
  stdout: string;
  stderr: string;
}

interface WorkerWindow {
  issueNumber: number;
  startedAt: string;
  completedAt: string;
}

export const productHardeningProjectReadBackFields = [
  "Northstar Lifecycle",
  "Status",
  "PR URL",
  "Merge SHA",
] as const;

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

export function createProductHardeningIssuePlan(runId: string): ProductHardeningIssuePlanItem[] {
  return [
    planIssue("A", [], runId),
    planIssue("B", ["A"], runId),
    planIssue("C", ["A"], runId),
    planIssue("D", ["B", "C"], runId),
    planIssue("E", ["D"], runId),
  ];
}

export function productHardeningEvidenceRoot(consumerRoot: string): string {
  return join(consumerRoot, ".northstar/runtime/evidence/product-hardening-live");
}

export async function runProductHardeningLiveE2E(env: ProductHardeningLiveEnv): Promise<ProductHardeningLiveResult> {
  if (!env.sdkCredentialsAvailable) {
    throw new Error("SDK credentials are required for product hardening live E2E; configure Codex/OpenCode local auth or OPENAI_API_KEY/CODEX_API_KEY/OPENCODE_API_KEY.");
  }
  if (!env.repo || !env.projectId || !env.token) {
    throw new Error("Product hardening live E2E requires repo, projectId, and token.");
  }

  return await runRealProductHardeningLivePath(env);
}

export async function writeProductHardeningConsumerConfig(input: {
  consumerRoot: string;
  repo: string;
  projectId: string;
}): Promise<void> {
  const workflowPath = join(input.consumerRoot, ".northstar/workflows/issue-to-pr-release.yaml");
  await mkdir(dirname(workflowPath), { recursive: true });
  await mkdir(join(input.consumerRoot, ".northstar/runtime"), { recursive: true });
  await writeFile(join(input.consumerRoot, ".northstar.yaml"), [
    'schema_version: "1.1"',
    "project:",
    "  name: product-hardening-live-consumer",
    `  root: "${input.consumerRoot}"`,
    "runtime:",
    "  db_path: .northstar/runtime/control-plane.sqlite3",
    "  host_adapter: codex",
    "  development_capacity: 2",
    "  release_capacity: 1",
    "  heartbeat_interval_seconds: 30",
    "  lease_timeout_seconds: 600",
    "  child_timeout_seconds: 900",
    "  watch_lock_stale_seconds: 120",
    "  max_recovery_attempts: 2",
    "  auto_release: true",
    "  session_scope: stage_root",
    "workflow:",
    "  package: builtin",
    "  id: issue_to_pr_release",
    '  version: "1.0"',
    "  domain: software_development",
    "  path: .northstar/workflows/issue-to-pr-release.yaml",
    "github:",
    `  repo: ${input.repo}`,
    "  intake:",
    "    enabled: true",
    "    label: northstar:ready",
    "  sync:",
    "    enabled: true",
    "    retry_backoff_seconds:",
    "      - 1",
    "      - 2",
    "  project:",
    "    enabled: true",
    `    project_id: ${input.projectId}`,
    "git:",
    "  base_branch: main",
    "  worktrees_dir: .northstar/runtime/worktrees",
    "  sync_worktree_dir: .northstar/runtime/sync-worktrees/main",
    "cleanup:",
    "  completed_worktrees: archive",
    "  keep_last: 5",
    "  failed_or_quarantined: keep",
    "policy:",
    "  github_sync_blocks_lifecycle: false",
    "  quarantine_requires_operator: true",
    "credentials:",
    "  github:",
    "    token_env: GITHUB_TOKEN",
    "    allow_gh_token_fallback: false",
    "  host_sdk:",
    "    codex:",
    "      mode: sdk_default",
    "    opencode:",
    "      mode: sdk_default",
  ].join("\n"));
  await writeFile(workflowPath, [
    "workflow:",
    "  id: issue_to_pr_release",
    '  version: "1.0"',
    "  domain: software_development",
    "  roles:",
    "    issue_worker:",
    "      run_mode: background_child",
    "      agent: build",
    "      model: gpt-5",
    "      load_skills:",
    "        - tdd",
    "      prompt_template: \"In {{worktree_path}}, implement the issue body exactly. Create or update only files requested by the issue body. Return {{expected_artifact_fields}}.\"",
    "      artifact: worker_result",
    "      timeout_seconds: 900",
    "      retry_policy:",
    "        max_attempts: 2",
    "        backoff_seconds:",
    "          - 1",
    "    pr_verifier:",
    "      run_mode: background_child",
    "      agent: review",
    "      model: gpt-5",
    "      load_skills:",
    "        - browser-qa",
    "      prompt_template: \"Verify the requested issue file exists in {{worktree_path}} and respond with PASS plus evidence. Return {{expected_artifact_fields}}.\"",
    "      artifact: evidence_packet",
    "      timeout_seconds: 900",
    "      retry_policy:",
    "        max_attempts: 2",
    "        backoff_seconds:",
    "          - 1",
    "    release_worker:",
    "      run_mode: background_child",
    "      agent: release",
    "      model: gpt-5",
    "      load_skills:",
    "        - git-master",
    "      artifact: release_result",
    "      timeout_seconds: 900",
    "  stages:",
    "    implementation:",
    "      lifecycle_state: running",
    "      role: issue_worker",
    "      on_success: verification",
    "      on_blocked: quarantined",
    "      on_failed_retryable: implementation",
    "      on_failed_terminal: failed",
    "    verification:",
    "      lifecycle_state: verifying",
    "      role: pr_verifier",
    "      on_pass: verified",
    "      on_success: verified",
    "      on_fail_retryable: implementation",
    "      on_fail_terminal: failed",
    "    release:",
    "      lifecycle_state: release_pending",
    "      role: release_worker",
    "      on_success: completed",
    "      on_blocked_transient: verified",
    "      on_failed_terminal: failed",
  ].join("\n"));
}

export async function writeBrowserEvidence(input: {
  consumerRoot: string;
  runId: string;
  issueUrls: string[];
  prUrls: string[];
  metrics: ProductHardeningMetrics;
  browserBin?: string;
}): Promise<string> {
  const evidenceRoot = productHardeningEvidenceRoot(input.consumerRoot);
  await mkdir(evidenceRoot, { recursive: true });
  const evidenceJsonPath = join(evidenceRoot, "browser-evidence.json");
  const evidenceHtmlPath = join(evidenceRoot, "browser-evidence.html");
  const screenshotPath = join(evidenceRoot, "browser-evidence.png");
  const redacted = redactSecrets({
    kind: "northstar-product-hardening-live-browser-evidence",
    captured_at: new Date().toISOString(),
    issue_urls: input.issueUrls,
    pr_urls: input.prUrls,
    metrics: input.metrics,
  });

  await writeFile(evidenceJsonPath, JSON.stringify(redacted, null, 2));
  await writeFile(evidenceHtmlPath, renderEvidenceHtml(redacted));
  await runHeadlessBrowserEvidence({
    htmlPath: evidenceHtmlPath,
    screenshotPath,
    browserBin: input.browserBin,
  });
  return evidenceJsonPath;
}

async function runRealProductHardeningLivePath(env: ProductHardeningLiveEnv): Promise<ProductHardeningLiveResult> {
  const metrics = emptyProductHardeningMetrics();
  const runId = `northstar-product-hardening-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const github = new GitHubSandboxClient({ repo: env.repo, token: env.token });
  const tempRoot = await mkdtemp(join(tmpdir(), "northstar-product-hardening-live-"));
  const consumerRoot = join(tempRoot, "consumer");
  const askpassPath = join(tempRoot, "git-askpass.sh");
  const gitTracePath = join(tempRoot, "git-trace2.jsonl");
  const commandLog: CommandResult[] = [];
  const createdIssues: CreatedPlanIssue[] = [];

  try {
    await writeGitAskpass(askpassPath);
    const liveProcessEnv = liveEnv(env.token, askpassPath, gitTracePath);
    await runCommand("git", ["clone", `https://github.com/${env.repo}.git`, consumerRoot], {
      cwd: tempRoot,
      env: liveProcessEnv,
      commandLog,
      timeoutMs: 180_000,
    });
    await runCommand("git", ["-C", consumerRoot, "config", "user.name", "Northstar Product Hardening Live"], {
      cwd: tempRoot,
      env: liveProcessEnv,
      commandLog,
    });
    await runCommand("git", ["-C", consumerRoot, "config", "user.email", "northstar-product-hardening@example.invalid"], {
      cwd: tempRoot,
      env: liveProcessEnv,
      commandLog,
    });
    await writeProductHardeningConsumerConfig({ consumerRoot, repo: env.repo, projectId: env.projectId });

    createdIssues.push(...await createLinkedIssues({
      github,
      projectId: env.projectId,
      token: env.token,
      runId,
    }));
    metrics.live_issues_created = createdIssues.length;

    await runProductionWatchToCompletion({
      consumerRoot,
      configPath: join(consumerRoot, ".northstar.yaml"),
      env: liveProcessEnv,
      commandLog,
      issueNumbers: createdIssues.map((issue) => issue.issueNumber),
    });

    const runtime = readRuntimeAssertions({
      consumerRoot,
      issueNumbers: createdIssues.map((issue) => issue.issueNumber),
      plan: createdIssues,
    });
    Object.assign(metrics, runtime.metrics);
    metrics.live_issues_created = createdIssues.length;
    metrics.live_secret_leaks += countSecretLeaks(JSON.stringify(runtime.redactionText));
    metrics.live_secret_leaks += countSecretLeaks(commandLog.map((entry) => `${entry.stdout}\n${entry.stderr}`).join("\n"));
    metrics.fake_production_path_used = 0;

    const projectReadBack = await readBackProjectAssertions({
      repo: env.repo,
      projectId: env.projectId,
      token: env.token,
      issues: runtime.issueResults,
    });
    metrics.live_project_lifecycle_completed = projectReadBack.lifecycleCompleted;
    metrics.live_project_status_done = projectReadBack.statusDone;
    metrics.github_project_status_mismatches = projectReadBack.mismatches;

    const browserEvidencePath = await writeBrowserEvidence({
      consumerRoot,
      runId,
      issueUrls: createdIssues.map((issue) => issue.issueUrl),
      prUrls: runtime.issueResults.map((issue) => issue.prUrl),
      metrics,
      browserBin: env.browserBin,
    });
    metrics.live_browser_tests_passed = 1;
    metrics.live_secret_leaks += countSecretLeaks(await readFile(browserEvidencePath, "utf8"));
    finalizeProductHardeningMetrics(metrics, {
      runtimeFlowComplete: metrics.live_completed_issues >= 5 && metrics.live_prs_merged >= 5,
      projectReadBackComplete: projectReadBack.checkedIssues >= 5,
      browserEvidenceComplete: metrics.live_browser_tests_passed >= 1,
      runtimeHistoryMetricsComplete: metrics.live_parallel_active_issue_workers >= 2 && metrics.dependency_order_violations === 0,
    });

    return {
      metrics,
      issueUrls: createdIssues.map((issue) => issue.issueUrl),
      prUrls: runtime.issueResults.map((issue) => issue.prUrl),
      browserEvidencePath,
    };
  } catch (error) {
    await cleanupCreatedIssues(github, createdIssues, error);
    const message = redactSecrets(error instanceof Error ? error.message : String(error));
    throw new Error(`Product hardening live E2E failed on the real production path: ${message}`);
  }
}

async function createLinkedIssues(input: {
  github: GitHubSandboxClient;
  projectId: string;
  token: string;
  runId: string;
}): Promise<CreatedPlanIssue[]> {
  const issueNumbers = new Map<string, number>();
  const created: CreatedPlanIssue[] = [];

  for (const item of createProductHardeningIssuePlan(input.runId)) {
    const issue = await input.github.createIssue({
      title: `${input.runId} issue ${item.key}`,
      body: renderIssueBody(item, issueNumbers),
    });
    issueNumbers.set(item.key, issue.number);
    await input.github.addLabels(issue.number, ["northstar:ready"]);
    await addIssueToProject({
      github: input.github,
      projectId: input.projectId,
      token: input.token,
      issueNumber: issue.number,
    });
    created.push({ ...item, issueNumber: issue.number, issueUrl: issue.html_url });
  }

  return created;
}

async function runProductionWatchToCompletion(input: {
  consumerRoot: string;
  configPath: string;
  env: NodeJS.ProcessEnv;
  commandLog: CommandResult[];
  issueNumbers: number[];
}): Promise<void> {
  const northstar = async () => await runCommand(process.execPath, [
    join(repoRoot, "src/cli/entrypoint.ts"),
    "watch",
    "--config",
    input.configPath,
    "--max-cycles",
    "1",
    "--interval-ms",
    "10",
    "--log-json",
  ], {
    cwd: input.consumerRoot,
    env: input.env,
    commandLog: input.commandLog,
    timeoutMs: 1_200_000,
  });

  for (let cycle = 0; cycle < 24; cycle += 1) {
    await northstar();
    if (allIssuesCompleted(input.consumerRoot, input.issueNumbers)) {
      return;
    }
  }

  throw new Error("Product hardening live watch did not complete all five dependency-linked issues within 24 cycles");
}

function allIssuesCompleted(consumerRoot: string, issueNumbers: number[]): boolean {
  const store = openConsumerStore(consumerRoot);
  try {
    return issueNumbers.every((issueNumber) => {
      try {
        return store.getIssue(`github:${issueNumber}`).lifecycle_state === "completed";
      } catch {
        return false;
      }
    });
  } finally {
    store.close();
  }
}

function readRuntimeAssertions(input: {
  consumerRoot: string;
  issueNumbers: number[];
  plan: CreatedPlanIssue[];
}): {
  metrics: Partial<ProductHardeningMetrics>;
  issueResults: Array<{ issueNumber: number; prUrl: string; mergeSha: string }>;
  redactionText: unknown;
} {
  const store = openConsumerStore(input.consumerRoot);
  try {
    const issueResults = input.issueNumbers.map((issueNumber) => {
      const snapshot = store.getIssue(`github:${issueNumber}`);
      const pr = snapshot.runtime_context_json.pr as { prUrl?: string } | undefined;
      const release = snapshot.runtime_context_json.release as { merge_sha?: string } | undefined;
      return {
        issueNumber,
        prUrl: String(pr?.prUrl ?? ""),
        mergeSha: String(release?.merge_sha ?? ""),
      };
    });
    const windows = input.issueNumbers.flatMap((issueNumber) => issueWorkerWindows(store, issueNumber));
    const metrics: Partial<ProductHardeningMetrics> = {
      live_completed_issues: input.issueNumbers.filter((issueNumber) => store.getIssue(`github:${issueNumber}`).lifecycle_state === "completed").length,
      live_prs_merged: issueResults.filter((issue) => issue.mergeSha.length > 0).length,
      dependency_order_violations: dependencyOrderViolations(store, input.plan),
      parallel_overlap_seconds: maxParallelOverlapSeconds(windows),
      live_parallel_active_issue_workers: maxActiveWorkers(windows),
    };
    return {
      metrics,
      issueResults,
      redactionText: {
        issues: input.issueNumbers.map((issueNumber) => store.getIssue(`github:${issueNumber}`)),
        history: input.issueNumbers.map((issueNumber) => store.listHistory(`github:${issueNumber}`)),
      },
    };
  } finally {
    store.close();
  }
}

async function readBackProjectAssertions(input: {
  repo: string;
  projectId: string;
  token: string;
  issues: Array<{ issueNumber: number; prUrl: string; mergeSha: string }>;
}): Promise<{
  checkedIssues: number;
  lifecycleCompleted: number;
  statusDone: number;
  mismatches: number;
}> {
  let checkedIssues = 0;
  let lifecycleCompleted = 0;
  let statusDone = 0;
  let mismatches = 0;

  for (const issue of input.issues) {
    const fields = await readProjectFieldsForIssue({
      repo: input.repo,
      projectId: input.projectId,
      token: input.token,
      issueNumber: issue.issueNumber,
    });
    checkedIssues += 1;
    lifecycleCompleted += fields["Northstar Lifecycle"] === "completed" ? 1 : 0;
    statusDone += fields.Status === "Done" ? 1 : 0;
    for (const field of productHardeningProjectReadBackFields) {
      if (!fields[field]) {
        mismatches += 1;
      }
    }
    if (fields["Northstar Lifecycle"] !== "completed") mismatches += 1;
    if (fields.Status !== "Done") mismatches += 1;
    if (fields["PR URL"] !== issue.prUrl) mismatches += 1;
    if (fields["Merge SHA"] !== issue.mergeSha) mismatches += 1;
  }

  return { checkedIssues, lifecycleCompleted, statusDone, mismatches };
}

async function readProjectFieldsForIssue(input: {
  repo: string;
  projectId: string;
  token: string;
  issueNumber: number;
}): Promise<Record<string, string>> {
  const [owner, name] = input.repo.split("/");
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
        query ProductHardeningProjectReadBack($owner: String!, $name: String!, $issueNumber: Int!) {
          repository(owner: $owner, name: $name) {
            issue(number: $issueNumber) {
              projectItems(first: 20) {
                nodes {
                  project { id }
                  fieldValues(first: 100) {
                    nodes {
                      ... on ProjectV2ItemFieldTextValue {
                        text
                        field { ... on ProjectV2Field { name } ... on ProjectV2SingleSelectField { name } }
                      }
                      ... on ProjectV2ItemFieldSingleSelectValue {
                        name
                        field { ... on ProjectV2Field { name } ... on ProjectV2SingleSelectField { name } }
                      }
                      ... on ProjectV2ItemFieldNumberValue {
                        number
                        field { ... on ProjectV2Field { name } ... on ProjectV2SingleSelectField { name } }
                      }
                    }
                  }
                }
              }
            }
          }
        }
      `,
      variables: { owner, name, issueNumber: input.issueNumber },
    }),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`GitHub Project read-back failed with ${response.status}: ${redactSecrets(text)}`);
  }
  const payload = JSON.parse(text) as {
    data?: {
      repository?: {
        issue?: {
          projectItems?: {
            nodes?: Array<{
              project?: { id?: string } | null;
              fieldValues?: { nodes?: ProjectFieldValueNode[] };
            } | null>;
          };
        } | null;
      } | null;
    };
    errors?: Array<{ message?: string }>;
  };
  if (payload.errors?.length) {
    throw new Error(`GitHub Project read-back failed: ${redactSecrets(JSON.stringify(payload.errors))}`);
  }
  const item = payload.data?.repository?.issue?.projectItems?.nodes?.find((node) => node?.project?.id === input.projectId);
  if (!item) {
    throw new Error(`GitHub Project read-back could not find issue #${input.issueNumber} in configured Project`);
  }

  const fields: Record<string, string> = {};
  for (const node of item.fieldValues?.nodes ?? []) {
    const fieldName = node?.field?.name;
    if (!fieldName) continue;
    if (typeof node.text === "string") fields[fieldName] = node.text;
    if (typeof node.name === "string") fields[fieldName] = node.name;
    if (typeof node.number === "number") fields[fieldName] = String(node.number);
  }
  return fields;
}

type ProjectFieldValueNode = {
  text?: string;
  name?: string;
  number?: number;
  field?: { name?: string } | null;
} | null;

function issueWorkerWindows(store: SqliteControlPlaneStore, issueNumber: number): WorkerWindow[] {
  const history = store.listHistory(`github:${issueNumber}`);
  const starts = history.filter((entry) =>
    entry.event_type === "child_run_started" &&
    entry.payload.role === "issue_worker" &&
    typeof entry.payload.child_run_id === "string"
  );
  return starts.flatMap((start) => {
    const completed = history.find((entry) =>
      entry.sequence > start.sequence &&
      entry.event_type === "child_artifact_received" &&
      entry.payload.child_run_id === start.payload.child_run_id
    );
    if (!completed) return [];
    return [{
      issueNumber,
      startedAt: start.created_at,
      completedAt: completed.created_at,
    }];
  });
}

function dependencyOrderViolations(store: SqliteControlPlaneStore, plan: CreatedPlanIssue[]): number {
  const byKey = new Map(plan.map((issue) => [issue.key, issue]));
  let violations = 0;
  for (const issue of plan) {
    const starts = issueWorkerWindows(store, issue.issueNumber);
    const startMs = starts.length > 0 ? Date.parse(starts[0].startedAt) : Number.NaN;
    for (const dependencyKey of issue.dependsOn) {
      const dependency = byKey.get(dependencyKey);
      if (!dependency) {
        violations += 1;
        continue;
      }
      const releaseCompleted = store
        .listHistory(`github:${dependency.issueNumber}`)
        .find((entry) => entry.event_type === "release_completed");
      const completedMs = releaseCompleted ? Date.parse(releaseCompleted.created_at) : Number.NaN;
      if (!Number.isFinite(startMs) || !Number.isFinite(completedMs) || startMs < completedMs) {
        violations += 1;
      }
    }
  }
  return violations;
}

function maxParallelOverlapSeconds(windows: WorkerWindow[]): number {
  let maxOverlapMs = 0;
  for (let i = 0; i < windows.length; i += 1) {
    for (let j = i + 1; j < windows.length; j += 1) {
      const first = windows[i];
      const second = windows[j];
      const overlapMs = Math.max(
        0,
        Math.min(Date.parse(first.completedAt), Date.parse(second.completedAt)) -
          Math.max(Date.parse(first.startedAt), Date.parse(second.startedAt)),
      );
      maxOverlapMs = Math.max(maxOverlapMs, overlapMs);
    }
  }
  return maxOverlapMs > 0 ? Math.max(1, Math.ceil(maxOverlapMs / 1000)) : 0;
}

function maxActiveWorkers(windows: WorkerWindow[]): number {
  const events = windows.flatMap((window) => [
    { at: Date.parse(window.startedAt), delta: 1 },
    { at: Date.parse(window.completedAt), delta: -1 },
  ]).sort((left, right) => left.at - right.at || right.delta - left.delta);
  let active = 0;
  let max = 0;
  for (const event of events) {
    active += event.delta;
    max = Math.max(max, active);
  }
  return max;
}

async function addIssueToProject(input: {
  github: GitHubSandboxClient;
  projectId: string;
  token: string;
  issueNumber: number;
}): Promise<void> {
  const issue = await input.github.readIssue(input.issueNumber) as SandboxIssue;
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

async function runHeadlessBrowserEvidence(input: {
  htmlPath: string;
  screenshotPath: string;
  browserBin?: string;
}): Promise<void> {
  const browser = await resolveBrowserBinary(input.browserBin);
  const url = pathToFileURL(input.htmlPath).href;
  const result = await runCommand(browser, [
    "--headless=new",
    "--disable-gpu",
    "--no-sandbox",
    "--dump-dom",
    `--screenshot=${input.screenshotPath}`,
    "--window-size=1280,800",
    url,
  ], {
    cwd: dirname(input.htmlPath),
    env: process.env,
    commandLog: [],
    timeoutMs: 120_000,
  });
  if (!result.stdout.includes("product-hardening-live-browser-pass")) {
    throw new Error("Headless browser evidence DOM did not include the pass marker");
  }
  const screenshot = await readFile(input.screenshotPath);
  if (!isPngSignature(screenshot)) {
    throw new Error("Headless browser evidence screenshot was not a valid PNG");
  }
}

async function resolveBrowserBinary(preferred?: string): Promise<string> {
  const configured = preferred ?? process.env.NORTHSTAR_BROWSER_BIN;
  if (configured) {
    return await validateBrowserBinary(configured);
  }

  const candidates = [
    "google-chrome",
    "google-chrome-stable",
    "chromium",
    "chromium-browser",
    "chrome",
    "microsoft-edge",
  ].filter((value): value is string => Boolean(value));

  for (const candidate of candidates) {
    try {
      return await validateBrowserBinary(candidate);
    } catch {
      // Try the next known browser binary name.
    }
  }

  throw new Error("Headless browser evidence requires Chrome, Chromium, Google Chrome, or Microsoft Edge. Set NORTHSTAR_BROWSER_BIN to a supported browser executable.");
}

async function validateBrowserBinary(candidate: string): Promise<string> {
  await access(candidate, constants.X_OK).catch((error: unknown) => {
    if (!candidate.includes("/")) return;
    throw error;
  });
  const result = await runCommand(candidate, ["--version"], {
    cwd: repoRoot,
    env: process.env,
    commandLog: [],
    timeoutMs: 15_000,
  });
  const versionOutput = [result.stdout, result.stderr].join("\n");
  if (!isSupportedBrowserVersionOutput(versionOutput)) {
    throw new Error([
      `Headless browser evidence requires Chrome, Chromium, Google Chrome, or Microsoft Edge; ${candidate} reported unsupported version output.`,
      "Set NORTHSTAR_BROWSER_BIN to a supported browser executable.",
    ].join(" "));
  }
  return candidate;
}

export function isSupportedBrowserVersionOutput(output: string): boolean {
  const normalized = output.trim();
  return [
    /^Chromium \d+(?:\.\d+){0,3}(?:\s|$)/,
    /^Google Chrome(?: for Testing)? \d+(?:\.\d+){0,3}(?:\s|$)/,
    /^Chrome \d+(?:\.\d+){0,3}(?:\s|$)/,
    /^Microsoft Edge \d+(?:\.\d+){0,3}(?:\s|$)/,
  ].some((pattern) => pattern.test(normalized));
}

export function isPngSignature(content: Uint8Array): boolean {
  const pngSignature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  return content.length >= pngSignature.length && pngSignature.every((byte, index) => content[index] === byte);
}

function planIssue(
  key: ProductHardeningIssuePlanItem["key"],
  dependsOn: ProductHardeningIssuePlanItem["dependsOn"],
  runId: string,
): ProductHardeningIssuePlanItem {
  return {
    key,
    dependsOn,
    consumerRunId: runId,
    outputFile: `product-hardening-live/${runId}/${key}.txt`,
    expectedContent: `${runId}:${key}`,
  };
}

function renderIssueBody(
  item: ProductHardeningIssuePlanItem,
  issueNumbers: Map<string, number>,
): string {
  const dependencies = item.dependsOn.map((key) => {
    const issueNumber = issueNumbers.get(key);
    if (!issueNumber) throw new Error(`Cannot render issue ${item.key}; dependency ${key} has not been created`);
    return `Depends-On: #${issueNumber}`;
  });
  return [
    `Product hardening live issue ${item.key}.`,
    "",
    ...dependencies,
    "",
    `Create or update ${item.outputFile}.`,
    `The file must contain exactly: ${item.expectedContent}`,
    "Do not edit files outside the requested path.",
  ].join("\n");
}

function renderEvidenceHtml(value: unknown): string {
  const json = escapeHtml(JSON.stringify(value, null, 2));
  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    "<title>Northstar Product Hardening Live Evidence</title>",
    "<style>body{font-family:system-ui,sans-serif;margin:32px;line-height:1.4}pre{white-space:pre-wrap;background:#f5f5f5;padding:16px;border:1px solid #ddd}</style>",
    "</head>",
    "<body>",
    '<main data-testid="product-hardening-live-browser-pass">',
    "<h1>product-hardening-live-browser-pass</h1>",
    `<pre>${json}</pre>`,
    "</main>",
    "</body>",
    "</html>",
  ].join("\n");
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

async function writeGitAskpass(path: string): Promise<void> {
  await writeFile(path, [
    "#!/usr/bin/env sh",
    "case \"$1\" in",
    "  *Username*) printf '%s\\n' x-access-token ;;",
    "  *) printf '%s\\n' \"$GITHUB_TOKEN\" ;;",
    "esac",
  ].join("\n"));
  await chmod(path, 0o700);
}

function liveEnv(token: string, askpassPath: string, gitTracePath: string): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GITHUB_TOKEN: token,
    GIT_ASKPASS: askpassPath,
    GIT_TERMINAL_PROMPT: "0",
    GIT_TRACE2_EVENT: gitTracePath,
  };
}

function runCommand(command: string, args: string[], options: {
  cwd: string;
  env: NodeJS.ProcessEnv;
  commandLog: CommandResult[];
  timeoutMs?: number;
}): Promise<CommandResult> {
  return new Promise((resolveResult, reject) => {
    const child = execFile(command, args, {
      cwd: options.cwd,
      env: options.env,
      encoding: "utf8",
      timeout: options.timeoutMs ?? 120_000,
      maxBuffer: 8 * 1024 * 1024,
    }, (error, stdout, stderr) => {
      const result = { command, args, stdout, stderr };
      options.commandLog.push(result);
      if (error) {
        reject(new Error(redactSecrets([
          `Command failed: ${command} ${args.join(" ")}`,
          stdout,
          stderr,
          error.message,
        ].join("\n"))));
        return;
      }
      resolveResult(result);
    });
    child.stdin?.end();
  });
}

function openConsumerStore(consumerRoot: string): SqliteControlPlaneStore {
  return SqliteControlPlaneStore.open(join(consumerRoot, ".northstar/runtime/control-plane.sqlite3"));
}

function countSecretLeaks(text: string): number {
  return /gh[opsu]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+|sk-[A-Za-z0-9_-]+/i.test(text) ? 1 : 0;
}

async function cleanupCreatedIssues(
  github: GitHubSandboxClient,
  issues: CreatedPlanIssue[],
  error: unknown,
): Promise<void> {
  const reason = redactSecrets(error instanceof Error ? error.message : String(error)).slice(0, 1000);
  for (const issue of issues) {
    try {
      await github.addIssueComment(issue.issueNumber, `Product hardening live E2E failed and cleaned up this issue.\n\nReason: ${reason}`);
    } catch {
      // Best-effort cleanup only.
    }
    try {
      await github.closeIssue(issue.issueNumber);
    } catch {
      // Best-effort cleanup only.
    }
  }
}
