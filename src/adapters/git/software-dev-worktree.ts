import { mkdir, rename, rm } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

import { redactSecrets } from "../../runtime/redaction.ts";
import { commandSpec } from "../platform/process.ts";
import type { GitCommand, GitCommandRunner } from "./executor.ts";
import { GitOperationError } from "./executor.ts";

interface PathImplementation {
  resolve(...paths: string[]): string;
  relative(from: string, to: string): string;
  isAbsolute(path: string): boolean;
  sep: string;
}

const defaultPath: PathImplementation = { resolve, relative, isAbsolute, sep };

export class SoftwareDevWorktreeOperator {
  private readonly options: {
    projectRoot: string;
    worktreesDir: string;
    baseBranch: string;
    runCommand: GitCommandRunner;
  };

  constructor(options: {
    projectRoot: string;
    worktreesDir: string;
    baseBranch: string;
    runCommand: GitCommandRunner;
  }) {
    this.options = options;
  }

  async prepareIssueWorktree(input: { issueNumber: number; slug: string }): Promise<{ path: string; branch: string; reused: boolean }> {
    const safeSlug = sanitizeSlug(input.slug);
    const branch = `northstar/issue-${input.issueNumber}-${safeSlug}`;
    const path = resolve(this.options.projectRoot, this.options.worktreesDir, `issue-${input.issueNumber}-${safeSlug}`);
    const sync = await this.options.runCommand(gitCommand(["-C", this.options.projectRoot, "fetch", "origin", this.options.baseBranch]));
    if (sync.exitCode !== 0) {
      throw new GitOperationError("WORKTREE_BASE_SYNC_FAILED", redactSecrets(sync.stderr));
    }
    const command = gitCommand(["-C", this.options.projectRoot, "worktree", "add", "-b", branch, path, `origin/${this.options.baseBranch}`]);
    const result = await this.options.runCommand(command);
    if (result.exitCode !== 0 && !/already exists/i.test(result.stderr)) {
      throw new GitOperationError("WORKTREE_CREATE_FAILED", redactSecrets(result.stderr));
    }
    return { path, branch, reused: result.exitCode !== 0 };
  }

  async commitAndPush(input: { worktreePath: string; branch: string; message: string }): Promise<{ pushed: true; commit_sha: string; reused?: true }> {
    const status = await this.options.runCommand(gitCommand(["-C", input.worktreePath, "status", "--porcelain"]));
    if (status.exitCode !== 0) {
      throw new GitOperationError("WORKTREE_STATUS_FAILED", redactSecrets(status.stderr));
    }
    if (status.stdout.trim().length === 0) {
      const head = await this.readCommit(input.worktreePath, "HEAD");
      const base = await this.readCommit(input.worktreePath, this.options.baseBranch);
      if (head === base) {
        throw new GitOperationError("WORKTREE_NO_CHANGES", "WORKTREE_NO_CHANGES");
      }
      const push = await this.options.runCommand(gitCommand(["-C", input.worktreePath, "push", "origin", input.branch]));
      if (push.exitCode !== 0) {
        if (isNonFastForwardPushRejection(push.stderr)) {
          return await this.reuseRemoteBranch(input.worktreePath, input.branch);
        }
        throw new GitOperationError("WORKTREE_GIT_FAILED", redactSecrets(push.stderr));
      }
      return { pushed: true, commit_sha: head, reused: true };
    }

    for (const command of [
      gitCommand(["-C", input.worktreePath, "add", "-A"]),
      gitCommand(["-C", input.worktreePath, "commit", "-m", input.message]),
      gitCommand(["-C", input.worktreePath, "push", "origin", input.branch]),
    ]) {
      const result = await this.options.runCommand(command);
      if (result.exitCode !== 0) {
        if (command.args.includes("push") && isNonFastForwardPushRejection(result.stderr)) {
          return await this.reuseRemoteBranch(input.worktreePath, input.branch);
        }
        throw new GitOperationError("WORKTREE_GIT_FAILED", redactSecrets(result.stderr));
      }
    }

    return { pushed: true, commit_sha: await this.readCommit(input.worktreePath, "HEAD") };
  }

  async archiveManagedWorktree(input: { worktreePath: string; archivePath: string }): Promise<{ archived: true; archivePath: string }> {
    this.assertManagedWorktreePath(input.worktreePath);
    this.assertArchivePath(input.archivePath);
    try {
      await mkdir(resolve(this.options.projectRoot, ".northstar/runtime/archive/worktrees"), { recursive: true });
      await rename(input.worktreePath, input.archivePath);
      return { archived: true, archivePath: input.archivePath };
    } catch (error) {
      throw new GitOperationError("WORKTREE_ARCHIVE_FAILED", redactSecrets(errorMessage(error)), { retryable: true });
    }
  }

  async deleteManagedWorktree(input: { worktreePath: string }): Promise<{ deleted: true }> {
    this.assertManagedWorktreePath(input.worktreePath);
    try {
      await rm(input.worktreePath, { recursive: true });
      return { deleted: true };
    } catch (error) {
      throw new GitOperationError("WORKTREE_DELETE_FAILED", redactSecrets(errorMessage(error)), { retryable: true });
    }
  }

  private async readCommit(worktreePath: string, ref: string): Promise<string> {
    const result = await this.options.runCommand(gitCommand(["-C", worktreePath, "rev-parse", ref]));
    if (result.exitCode !== 0) {
      throw new GitOperationError("WORKTREE_GIT_FAILED", redactSecrets(result.stderr));
    }
    return result.stdout.trim();
  }

  private async reuseRemoteBranch(worktreePath: string, branch: string): Promise<{ pushed: true; commit_sha: string; reused: true }> {
    const remote = await this.options.runCommand(gitCommand(["-C", worktreePath, "ls-remote", "origin", `refs/heads/${branch}`]));
    if (remote.exitCode !== 0) {
      throw new GitOperationError("WORKTREE_GIT_FAILED", redactSecrets(remote.stderr));
    }
    const commitSha = remote.stdout.trim().split(/\s+/)[0] ?? "";
    if (!commitSha) {
      throw new GitOperationError("WORKTREE_GIT_FAILED", `Remote branch ${branch} was not found after push rejection`);
    }
    return { pushed: true, commit_sha: commitSha, reused: true };
  }

  private assertManagedWorktreePath(path: string): void {
    if (!isPathInside(resolve(this.options.projectRoot, this.options.worktreesDir), path)) {
      throw new GitOperationError("WORKTREE_UNMANAGED_PATH", "Worktree path is outside the managed worktrees directory");
    }
  }

  private assertArchivePath(path: string): void {
    if (!isPathInside(resolve(this.options.projectRoot, ".northstar/runtime/archive/worktrees"), path)) {
      throw new GitOperationError("WORKTREE_ARCHIVE_PATH_UNSAFE", "Archive path is outside the managed archive directory");
    }
  }
}

export function createIssueWorktreeCommandPlan(input: {
  projectRoot: string;
  worktreePath: string;
  branch: string;
  baseBranch: string;
}): GitCommand[] {
  return [
    gitCommand(["-C", input.projectRoot, "fetch", "origin", input.baseBranch]),
    gitCommand(["-C", input.projectRoot, "worktree", "add", "-b", input.branch, input.worktreePath, `origin/${input.baseBranch}`]),
  ];
}

export function sanitizeSlug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "issue";
}

function gitCommand(args: string[]): GitCommand {
  const spec = commandSpec("git", args)
  const [command, ...safeArgs] = spec.argv;
  return { command, args: safeArgs };
}

export function isPathInside(root: string, path: string, pathImpl: PathImplementation = defaultPath): boolean {
  const resolvedRoot = pathImpl.resolve(root);
  const resolvedPath = pathImpl.resolve(path);
  const relativePath = pathImpl.relative(resolvedRoot, resolvedPath);
  return relativePath !== ""
    && relativePath !== ".."
    && !relativePath.startsWith(`..${pathImpl.sep}`)
    && !pathImpl.isAbsolute(relativePath);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isNonFastForwardPushRejection(stderr: string): boolean {
  return /\[rejected\].*\(fetch first\)|non-fast-forward|Updates were rejected/i.test(stderr);
}
