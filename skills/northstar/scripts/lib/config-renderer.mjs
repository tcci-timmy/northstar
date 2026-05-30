import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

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

export async function renderNorthstarConfigDraft(input) {
  const configPath = input.path ?? resolve(input.projectRoot ?? input.cwd ?? process.cwd(), ".northstar.yaml");
  const projectRoot = input.projectRoot ?? input.cwd ?? dirname(configPath);
  const template = await loadTemplate(input.templatePath ?? defaultTemplatePath());
  const content = template
    .replaceAll("__PROJECT_NAME__", input.projectName ?? basename(projectRoot))
    .replaceAll("__PROJECT_ROOT__", projectRoot)
    .replaceAll("__GITHUB_REPO__", input.githubRepo ?? "")
    .replaceAll("__BASE_BRANCH__", input.baseBranch ?? "main");

  return {
    path: configPath,
    content,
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
  const repo = githubRepo ?? await readGitHubRepo(projectRoot);
  return renderNorthstarConfigDraft({
    path: resolve(projectRoot, ".northstar.yaml"),
    projectName: basename(projectRoot),
    projectRoot,
    githubRepo: repo ?? "",
    baseBranch,
  });
}

function defaultTemplatePath() {
  return resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "templates", "northstar.yaml");
}

async function readGitHubRepo(cwd) {
  const remote = await new Promise((resolveRemote) => {
    execFile("git", ["config", "--get", "remote.origin.url"], { cwd, encoding: "utf8" }, (error, stdout) => {
      resolveRemote(error ? "" : stdout);
    });
  });

  return parseGitHubRemote(remote);
}
