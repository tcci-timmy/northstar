import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { loadConfig } from "../../src/config/load-config.ts";
import { SqliteControlPlaneStore } from "../../src/runtime/store.ts";
import { requireManagedPiLiveEnv, type ManagedPiLiveEnv } from "./env.ts";
import { readManagedIssueEvidence, type ManagedIssueEvidence, validatePiSessionFiles } from "./runtime-evidence.ts";

const require = createRequire(import.meta.url);
const tsxLoader = require.resolve("tsx");
const runtimeRoot = resolve(import.meta.dirname, "../..");
const entrypoint = resolve(runtimeRoot, "src/cli/entrypoint.ts");
export const LIVE_TEST_TIMEOUT_MS = 60 * 60_000;

export interface ManagedIssueRun {
  issueNumber: number;
  issueId: string;
  issueUrl?: string;
  originalTestCommand?: string;
}

export interface ManagedWatchProcess {
  readonly pid: number | undefined;
  readonly output: Promise<string>;
  stop(signal?: NodeJS.Signals): Promise<void>;
}

export class ManagedPiLiveHarness {
  readonly env: ManagedPiLiveEnv;
  readonly dbPath: string;
  readonly config: ReturnType<typeof loadConfig>;
  private readonly processEnv: NodeJS.ProcessEnv;

  constructor(env: ManagedPiLiveEnv = requireManagedPiLiveEnv()) {
    this.env = env;
    this.config = loadConfig(env.configPath);
    this.dbPath = resolve(this.config.project.root, this.config.runtime.dbPath);
    this.processEnv = {
      ...process.env,
      NORTHSTAR_CONFIG: env.configPath,
      NORTHSTAR_LIVE_GITHUB_REPO: env.repo,
    };
  }

  async runCli(args: string[], options: { timeoutMs?: number } = {}): Promise<string> {
    const result = await this.spawnNode([entrypoint, ...args], options.timeoutMs ?? 120_000);
    if (result.exitCode !== 0) {
      throw new Error(`Northstar CLI failed (${result.exitCode}): ${result.output.slice(-4_000)}`);
    }
    return result.output;
  }

  async runGh(args: string[], options: { timeoutMs?: number } = {}): Promise<string> {
    const result = await this.spawnCommand("gh", args, options.timeoutMs ?? 60_000);
    if (result.exitCode !== 0) throw new Error(`gh failed (${result.exitCode}): ${result.output.slice(-4_000)}`);
    return result.output;
  }

  async readIssue(issueNumber: number): Promise<Record<string, unknown>> {
    return JSON.parse(await this.runGh(["issue", "view", String(issueNumber), "--repo", this.env.repo, "--json", "number,state,title,url,labels,body"]));
  }

  async assertRealIssue(issueNumber: number): Promise<Record<string, unknown>> {
    const issue = await this.readIssue(issueNumber);
    if (issue.number !== issueNumber || typeof issue.url !== "string" || !issue.url.startsWith(`https://github.com/${this.env.repo}/issues/`)) {
      throw new Error(`GitHub issue ${issueNumber} was not independently read from ${this.env.repo}`);
    }
    return issue;
  }

  async readPullRequest(prNumber: number): Promise<Record<string, unknown>> {
    return JSON.parse(await this.runGh(["pr", "view", String(prNumber), "--repo", this.env.repo, "--json", "number,state,url,mergeCommit,headRefName,baseRefName"]));
  }

  async listPullRequestsForBranch(branch: string): Promise<Array<Record<string, unknown>>> {
    const value = JSON.parse(await this.runGh(["pr", "list", "--repo", this.env.repo, "--state", "all", "--head", branch, "--json", "number,state,url,mergeCommit,headRefName,baseRefName"]));
    if (!Array.isArray(value)) throw new Error("gh pr list did not return an array");
    return value.filter((item): item is Record<string, unknown> => item !== null && typeof item === "object" && !Array.isArray(item));
  }

  async listPullRequestsForIssue(issueNumber: number): Promise<Array<Record<string, unknown>>> {
    const value = JSON.parse(await this.runGh(["pr", "list", "--repo", this.env.repo, "--state", "all", "--limit", "1000", "--json", "number,state,url,mergeCommit,headRefName,baseRefName"]));
    if (!Array.isArray(value)) throw new Error("gh pr list did not return an array");
    const branchPattern = new RegExp(`(^|/)issue-${issueNumber}(?:-|$)`);
    return value.filter((item): item is Record<string, unknown> => {
      if (item === null || typeof item !== "object" || Array.isArray(item)) return false;
      const branch = (item as Record<string, unknown>).headRefName;
      return typeof branch === "string" && branchPattern.test(branch);
    });
  }

  async intakeIssue(issueNumber: number): Promise<void> {
    await this.runCli(["intake", "--config", this.env.configPath, "--issue", String(issueNumber)]);
  }

  startWatch(options: { maxCycles?: number; intervalMs?: number } = {}): ManagedWatchProcess {
    const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "--import", tsxLoader, entrypoint, "watch", "--config", this.env.configPath, "--max-cycles", String(options.maxCycles ?? 3_600), "--interval-ms", String(options.intervalMs ?? 1_000), "--log", "json"], {
      cwd: runtimeRoot,
      env: this.processEnv,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout?.on("data", (chunk: Buffer) => { output += chunk.toString(); });
    child.stderr?.on("data", (chunk: Buffer) => { output += chunk.toString(); });
    const completion = new Promise<{ exitCode: number | null; output: string }>((resolveCompletion, reject) => {
      child.once("error", reject);
      child.once("close", (exitCode) => resolveCompletion({ exitCode, output }));
    });
    return {
      pid: child.pid,
      output: completion.then((result) => result.output),
      stop: async (signal = "SIGTERM") => await stopChild(child, completion, signal),
    };
  }

  async runIssue(issueNumber: number, terminal: readonly string[] = ["completed", "quarantined"]): Promise<ManagedIssueRun> {
    const issue = await this.assertRealIssue(issueNumber);
    await this.intakeIssue(issueNumber);
    const watch = this.startWatch();
    try {
      await this.waitForLifecycle(issueNumber, terminal, LIVE_TEST_TIMEOUT_MS);
      await this.assertRealIssue(issueNumber);
      return { issueNumber, issueId: `github:${issueNumber}`, issueUrl: typeof issue.url === "string" ? issue.url : undefined };
    } finally {
      await watch.stop();
    }
  }

  async waitForLifecycle(issueNumber: number, lifecycles: readonly string[], timeoutMs: number): Promise<ManagedIssueEvidence> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const evidence = readManagedIssueEvidence({ dbPath: this.dbPath, issueId: `github:${issueNumber}`, configPath: this.env.configPath });
      if (lifecycles.includes(evidence.lifecycle)) {
        return await this.inspect(issueNumber);
      }
      await delay(1_000);
    }
    throw new Error(`Timed out waiting for issue ${issueNumber} to reach ${lifecycles.join(", ")}`);
  }

  async waitForManagedEvent(issueNumber: number, eventType: string, timeoutMs = 60 * 60_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const store = SqliteControlPlaneStore.open(this.dbPath);
      try {
        if (store.listHistory(`github:${issueNumber}`).some((entry) => entry.event_type === eventType)) return;
      } finally {
        store.close();
      }
      await delay(1_000);
    }
    throw new Error(`Timed out waiting for ${eventType} on issue ${issueNumber}`);
  }

  async waitForRunningDescendants(issueNumber: number, minimum = 2, timeoutMs = 60 * 60_000): Promise<ManagedIssueEvidence> {
    return await this.waitForEvidence(issueNumber, (evidence) => evidence.runs.filter((run) => run.status === "running").length >= minimum, timeoutMs);
  }

  async waitForPullRequest(issueNumber: number, timeoutMs = 60 * 60_000): Promise<{ evidence: ManagedIssueEvidence; pullRequest: Record<string, unknown> }> {
    return await this.waitForEvidence(issueNumber, async (evidence) => {
      const prNumber = Number(evidence.pullRequestsCreated[0]);
      if (!Number.isInteger(prNumber) || prNumber <= 0) return false;
      await this.readPullRequest(prNumber);
      return true;
    }, timeoutMs, false).then(async (evidence) => {
      const prNumber = Number(evidence.pullRequestsCreated[0]);
      return { evidence, pullRequest: await this.readPullRequest(prNumber) };
    });
  }

  async waitForEvidence(
    issueNumber: number,
    predicate: (evidence: ManagedIssueEvidence) => boolean | Promise<boolean>,
    timeoutMs = 60 * 60_000,
    validateSessions = true,
  ): Promise<ManagedIssueEvidence> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const evidence = readManagedIssueEvidence({ dbPath: this.dbPath, issueId: `github:${issueNumber}`, configPath: this.env.configPath });
      if (await predicate(evidence)) return validateSessions ? await this.inspect(issueNumber) : evidence;
      await delay(1_000);
    }
    throw new Error(`Timed out waiting for live evidence on issue ${issueNumber}`);
  }

  async inspect(issueNumber: number): Promise<ManagedIssueEvidence> {
    const evidence = readManagedIssueEvidence({ dbPath: this.dbPath, issueId: `github:${issueNumber}`, configPath: this.env.configPath });
    const sessions = await validatePiSessionFiles(evidence.piSessionFiles);
    const implementationRootFiles = new Set(Object.values(evidence.stageSessions ?? {})
      .filter((session) => session.stage === "implementation")
      .map((session) => session.root_session_file));
    const prNumber = Number(evidence.pullRequestsCreated[0]);
    const pullRequest = Number.isInteger(prNumber) && prNumber > 0 ? await this.readPullRequest(prNumber) : undefined;
    return {
      ...evidence,
      prState: typeof pullRequest?.state === "string" ? pullRequest.state : undefined,
      realRootModelTurns: sessions
        .filter((session) => implementationRootFiles.has(session.path))
        .reduce((total, session) => total + session.modelTurns, 0),
    };
  }

  async runCorrectionIssue(issueNumber: number): Promise<ManagedIssueRun> {
    const issue = await this.assertRealIssue(issueNumber);
    await this.intakeIssue(issueNumber);
    const firstWatch = this.startWatch();
    let originalTestCommand: string | undefined;
    try {
      const prepared = await this.waitForPullRequest(issueNumber);
      const pullRequest = prepared.pullRequest;
      const branch = pullRequest.headRefName;
      if (typeof branch !== "string" || branch.length === 0) throw new Error("Live correction PR did not expose a branch");
      await firstWatch.stop();
      originalTestCommand = await this.injectTestRegression(branch);
    } finally {
      await firstWatch.stop();
    }

    const secondWatch = this.startWatch();
    try {
      await this.waitForLifecycle(issueNumber, ["completed"], LIVE_TEST_TIMEOUT_MS);
      await this.assertRealIssue(issueNumber);
      return { issueNumber, issueId: `github:${issueNumber}`, issueUrl: typeof issue.url === "string" ? issue.url : undefined, originalTestCommand };
    } finally {
      await secondWatch.stop();
    }
  }

  private async injectTestRegression(branch: string): Promise<string> {
    const clone = await mkdtemp(join(tmpdir(), "northstar-live-correction-"));
    const injectedTestCommand = "node -e \"process.exit(1)\"";
    try {
      await this.runRequiredCommand("git", ["clone", "--branch", branch, "--single-branch", `https://github.com/${this.env.repo}.git`, clone], 10 * 60_000);
      const packagePath = join(clone, "package.json");
      const packageJson = JSON.parse(await readFile(packagePath, "utf8")) as { scripts?: Record<string, unknown> };
      const originalTestCommand = packageJson.scripts?.test;
      if (typeof originalTestCommand !== "string" || originalTestCommand.length === 0) throw new Error("Live correction branch package.json is missing scripts.test");
      packageJson.scripts = { ...packageJson.scripts, test: injectedTestCommand };
      await writeFile(packagePath, `${JSON.stringify(packageJson, null, 2)}\n`, "utf8");
      await this.runRequiredCommand("git", ["-C", clone, "add", "package.json"], 60_000);
      await this.runRequiredCommand("git", ["-C", clone, "-c", "user.name=Northstar Live E2E", "-c", "user.email=northstar-live-e2e@users.noreply.github.com", "commit", "-m", "test: inject verifier regression"], 60_000);
      const injectedCommit = (await this.runRequiredCommand("git", ["-C", clone, "rev-parse", "HEAD"], 60_000)).trim();
      await this.runRequiredCommand("git", ["-C", clone, "push", "origin", branch], 10 * 60_000);

      const remoteRef = (await this.runRequiredCommand("git", ["ls-remote", `https://github.com/${this.env.repo}.git`, `refs/heads/${branch}`], 60_000)).trim();
      const remoteHead = remoteRef.split(/\s+/)[0];
      if (remoteHead !== injectedCommit) {
        throw new Error(`Live correction push was not authoritative: expected ${injectedCommit}, observed ${remoteHead || "missing"}`);
      }
      const remotePackage = JSON.parse(await this.runGh([
        "api",
        `repos/${this.env.repo}/contents/package.json`,
        "--method",
        "GET",
        "-f",
        `ref=${branch}`,
      ])) as { content?: unknown; encoding?: unknown };
      if (remotePackage.encoding !== "base64" || typeof remotePackage.content !== "string") {
        throw new Error("Live correction remote package.json did not return base64 content");
      }
      const observedPackage = JSON.parse(Buffer.from(remotePackage.content, "base64").toString("utf8")) as { scripts?: Record<string, unknown> };
      if (observedPackage.scripts?.test !== injectedTestCommand) {
        throw new Error("Live correction regression was not observable on the authoritative remote revision");
      }
      return originalTestCommand;
    } finally {
      await rm(clone, { recursive: true, force: true });
    }
  }

  private async runRequiredCommand(command: string, args: string[], timeoutMs: number): Promise<string> {
    const result = await this.spawnCommand(command, args, timeoutMs);
    if (result.exitCode !== 0) {
      throw new Error(`${command} failed (${result.exitCode}): ${result.output.slice(-4_000)}`);
    }
    return result.output;
  }

  private async spawnNode(args: string[], timeoutMs: number): Promise<{ exitCode: number | null; output: string }> {
    return await this.spawnCommand(process.execPath, ["--disable-warning=ExperimentalWarning", "--import", tsxLoader, ...args], timeoutMs);
  }

  private async spawnCommand(command: string, args: string[], timeoutMs: number): Promise<{ exitCode: number | null; output: string }> {
    const child = spawn(command, args, { cwd: runtimeRoot, env: this.processEnv, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout?.on("data", (chunk: Buffer) => { output += chunk.toString(); });
    child.stderr?.on("data", (chunk: Buffer) => { output += chunk.toString(); });
    const completion = new Promise<{ exitCode: number | null; output: string }>((resolveCompletion, reject) => {
      child.once("error", reject);
      child.once("close", (exitCode) => resolveCompletion({ exitCode, output }));
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<never>((_resolveTimeout, reject) => {
        timer = setTimeout(() => {
          child.kill("SIGTERM");
          reject(new Error(`${command} timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      });
      return await Promise.race([completion, timeout]);
    } catch (error) {
      await stopChild(child, completion, "SIGTERM");
      throw error;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}

async function stopChild(
  child: ReturnType<typeof spawn>,
  completion: Promise<{ exitCode: number | null; output: string }>,
  signal: NodeJS.Signals,
): Promise<void> {
  if (child.exitCode !== null) return;
  child.kill(signal);
  await Promise.race([
    completion.then(() => undefined),
    delay(10_000).then(async () => {
      child.kill("SIGKILL");
      await completion;
    }),
  ]);
}
