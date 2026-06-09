import { execFile } from "node:child_process";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { promisify } from "node:util";
import { buildCliCommand, optionValue } from "./northstar.ts";

const execFileAsync = promisify(execFile);
const PLANNING_COMMANDS = new Set(["plan-grill", "plan-spec", "plan-implementation", "plan-issues"]);

export function isPlanningCommand(command: string | undefined): boolean {
  return typeof command === "string" && PLANNING_COMMANDS.has(command);
}

export async function runPlanningCommand(argv: string[]): Promise<unknown> {
  const built = buildCliCommand(argv);
  if (!isPlanningCommand(built.command)) {
    throw new Error(`Unknown planning command: ${built.command}`);
  }

  if (built.command === "plan-grill") {
    const { generatePlanningGrill } = await import("../../skills/northstar/scripts/lib/planning-pipeline.mjs");
    const briefPath = requireOptionValue(built.args, "--brief");
    const result = generatePlanningGrill({
      briefText: await readFile(briefPath, "utf8"),
      briefPath,
    });
    await maybeWriteOutput(built.args, result.markdown);
    return outputResult(result, built.args);
  }

  if (built.command === "plan-spec") {
    const { generatePlanningSpec } = await import("../../skills/northstar/scripts/lib/planning-pipeline.mjs");
    const briefPath = requireOptionValue(built.args, "--brief");
    const answersPath = optionValue(built.args, "--answers");
    const result = generatePlanningSpec({
      briefText: await readFile(briefPath, "utf8"),
      answersText: answersPath ? await readFile(answersPath, "utf8") : "",
      briefPath,
      ...(answersPath ? { answersPath } : {}),
    });
    await maybeWriteOutput(built.args, result.markdown);
    return outputResult(result, built.args);
  }

  if (built.command === "plan-implementation") {
    const { generateImplementationPlan } = await import("../../skills/northstar/scripts/lib/planning-pipeline.mjs");
    const specPath = requireOptionValue(built.args, "--spec");
    const result = generateImplementationPlan({
      specText: await readFile(specPath, "utf8"),
      specPath,
      repoRoot: built.config.project.root,
      repoFiles: await collectRepoFiles(built.config.project.root),
    });
    await maybeWriteOutput(built.args, result.markdown);
    return outputResult(result, built.args);
  }

  const { generateIssueDraftsFromSpecPlan } = await import("../../skills/northstar/scripts/lib/spec-plan-intake.mjs");
  const specPath = requireOptionValue(built.args, "--spec");
  const planPath = requireOptionValue(built.args, "--plan");
  const apply = built.args.includes("--apply");
  const result = generateIssueDraftsFromSpecPlan({
    specText: await readFile(specPath, "utf8"),
    planText: await readFile(planPath, "utf8"),
    specPath,
    planPath,
    repo: built.config.github.repo,
    projectId: built.config.github.project?.projectId,
    mode: apply ? "apply" : "dry-run",
    confirmed: built.args.includes("--confirmed"),
    repoFiles: await collectRepoFiles(built.config.project.root),
  });

  if (apply) {
    return {
      ...result,
      createdIssues: await createIssuesWithGh({
        repo: built.config.github.repo,
        label: built.config.github.intake.label,
        issueDrafts: result.issueDrafts,
      }),
    };
  }

  return result;
}

function requireOptionValue(args: string[], option: string): string {
  const value = optionValue(args, option);
  if (!value) {
    throw new Error(`${option} is required`);
  }
  return value;
}

async function maybeWriteOutput(args: string[], content: string): Promise<string | undefined> {
  const out = optionValue(args, "--out");
  if (!out) return undefined;
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, content, "utf8");
  return out;
}

function outputResult(result: Record<string, unknown>, args: string[]): Record<string, unknown> {
  const out = optionValue(args, "--out");
  return out ? { ...result, outputPath: out } : result;
}

async function createIssuesWithGh(input: {
  repo: string;
  label: string;
  issueDrafts: Array<{ title: string; body: string }>;
}): Promise<Array<{ title: string; url: string }>> {
  const created: Array<{ title: string; url: string; issueNumber: number; draftBody: string }> = [];

  for (const draft of input.issueDrafts) {
    const { stdout } = await execFileAsync("gh", [
      "issue",
      "create",
      "--repo",
      input.repo,
      "--title",
      draft.title,
      "--body",
      draft.body,
    ], { encoding: "utf8" });

    const url = stdout.trim();
    created.push({
      title: draft.title,
      url,
      issueNumber: parseIssueNumberFromIssueUrl(url),
      draftBody: draft.body,
    });
  }

  const createdIssueNumbers = created.map((issue) => issue.issueNumber);

  for (const issue of created) {
    const rewrittenBody = rewriteGeneratedDependencyMarkers(issue.draftBody, createdIssueNumbers);
    if (rewrittenBody !== issue.draftBody) {
      await execFileAsync("gh", [
        "issue",
        "edit",
        String(issue.issueNumber),
        "--repo",
        input.repo,
        "--body",
        rewrittenBody,
      ], { encoding: "utf8" });
    }
  }

  if (input.label.trim() !== "") {
    for (const issue of created) {
      await execFileAsync("gh", [
        "issue",
        "edit",
        String(issue.issueNumber),
        "--repo",
        input.repo,
        "--add-label",
        input.label,
      ], { encoding: "utf8" });
    }
  }

  return created.map((issue) => ({ title: issue.title, url: issue.url }));
}

function parseIssueNumberFromIssueUrl(url: string): number {
  const match = url.match(/\/issues\/(\d+)\/?$/);
  if (!match) {
    throw new Error(`Unable to parse GitHub issue number from URL: ${url}`);
  }

  const issueNumber = Number(match[1]);
  if (!Number.isInteger(issueNumber) || issueNumber <= 0) {
    throw new Error(`Invalid GitHub issue number parsed from URL: ${url}`);
  }

  return issueNumber;
}

function rewriteGeneratedDependencyMarkers(body: string, createdIssueNumbers: number[]): string {
  return body.replace(/^(Depends-On|Blocked-By):\s*#(\d+)\s*$/gm, (_match, marker: string, placeholder: string) => {
    const target = createdIssueNumbers[Number(placeholder) - 1];
    if (!Number.isInteger(target) || target <= 0) {
      throw new Error(`Dependency marker #${placeholder} could not be resolved to a created issue number.`);
    }
    return `${marker}: #${target}`;
  });
}

async function collectRepoFiles(root: string): Promise<string[]> {
  const ignored = new Set([".git", "node_modules", ".northstar", ".venv", ".idea", ".vscode", "dist", "build"]);
  const maxFiles = 600;
  const files: string[] = [];

  async function walk(dir: string): Promise<void> {
    if (files.length >= maxFiles) {
      return;
    }

    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (files.length >= maxFiles) {
        return;
      }

      if (entry.name.startsWith(".")) {
        if (entry.name !== ".github") {
          continue;
        }
      }

      if (ignored.has(entry.name)) {
        continue;
      }

      const absolute = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(absolute);
        continue;
      }

      if (!entry.isFile()) {
        continue;
      }

      const rel = relative(root, absolute).replaceAll("\\", "/");
      if (rel && !rel.startsWith("..")) {
        files.push(rel);
      }
    }
  }

  await walk(root);
  return files.sort();
}
