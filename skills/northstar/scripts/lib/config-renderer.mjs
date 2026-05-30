import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const GITHUB_REPO_REQUIRED_ERROR = "NORTHSTAR_CONFIG_RENDER_GITHUB_REPO_REQUIRED";

export async function loadTemplate(path) {
  return readFile(path, "utf8");
}

export function parseGitHubRemote(remote) {
  const trimmed = String(remote ?? "").trim();
  const httpsMatch = trimmed.match(/^https:\/\/github\.com\/([^/\s]+)\/([^/\s]+?)(?:\.git)?$/);
  if (httpsMatch) {
    return `${httpsMatch[1]}/${httpsMatch[2]}`;
  }

  const sshMatch = trimmed.match(/^git@github\.com:([^/\s]+)\/([^/\s]+?)(?:\.git)?$/);
  if (sshMatch) {
    return `${sshMatch[1]}/${sshMatch[2]}`;
  }

  return undefined;
}

export function parseGitHubRepo(repo) {
  const value = String(repo ?? "");
  return /^[^/\s]+\/[^/\s]+$/.test(value) ? value : undefined;
}

export async function renderNorthstarConfigDraft(input) {
  const configPath = input.path ?? resolve(input.projectRoot ?? input.cwd ?? process.cwd(), ".northstar.yaml");
  const projectRoot = input.projectRoot ?? input.cwd ?? dirname(configPath);
  const githubRepo = normalizeGitHubRepo(input.githubRepo);
  if (githubRepo === undefined) {
    throw newNorthstarConfigRenderError(GITHUB_REPO_REQUIRED_ERROR);
  }

  const template = await loadTemplate(input.templatePath ?? defaultTemplatePath());
  const content = template
    .replaceAll("__PROJECT_NAME__", input.projectName ?? basename(projectRoot))
    .replaceAll("__PROJECT_ROOT__", projectRoot)
    .replaceAll("__GITHUB_REPO__", githubRepo)
    .replaceAll("__BASE_BRANCH__", input.baseBranch ?? "main");

  return {
    path: configPath,
    content,
    skill_bootstrap_config_draft_created: 1,
    skill_bootstrap_requires_confirmation: 1,
  };
}

export async function maybeWriteConfig({ path, content, confirmed }) {
  if (!confirmed) {
    return { path, wrote: false };
  }

  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content, "utf8");
  return { path, wrote: true };
}

export async function renderConfigFromCwd({ cwd, githubRepo, baseBranch = "main" } = {}) {
  const projectRoot = resolve(cwd ?? process.cwd());
  const repo = githubRepo === undefined
    ? await readGitHubRepo(projectRoot)
    : normalizeGitHubRepo(githubRepo);
  if (repo === undefined) {
    throw newNorthstarConfigRenderError(GITHUB_REPO_REQUIRED_ERROR);
  }

  return renderNorthstarConfigDraft({
    path: resolve(projectRoot, ".northstar.yaml"),
    projectName: basename(projectRoot),
    projectRoot,
    githubRepo: repo,
    baseBranch,
  });
}

function normalizeGitHubRepo(repo) {
  if (repo === undefined || repo === null) {
    return undefined;
  }

  return parseGitHubRepo(repo);
}

function newNorthstarConfigRenderError(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

function defaultTemplatePath() {
  return resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "templates", "northstar.yaml");
}

async function readGitHubRepo(cwd) {
  const repoRoot = await runGit(["rev-parse", "--show-toplevel"], cwd);
  if (repoRoot === undefined) {
    return undefined;
  }

  const remote = await runGit(["config", "--local", "--get", "remote.origin.url"], repoRoot.trim());

  return parseGitHubRemote(remote);
}

async function runGit(args, cwd) {
  return new Promise((resolveOutput) => {
    execFile("git", args, { cwd, encoding: "utf8" }, (error, stdout) => {
      resolveOutput(error ? undefined : stdout);
    });
  });
}
