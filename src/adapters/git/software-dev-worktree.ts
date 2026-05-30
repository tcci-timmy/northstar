import { resolve } from "node:path";

import { redactSecrets } from "../../runtime/redaction.ts";
import { commandSpec } from "../platform/process.ts";
import type { GitCommand, GitCommandRunner } from "./executor.ts";
import { GitOperationError } from "./executor.ts";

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
    const command = gitCommand(["-C", this.options.projectRoot, "worktree", "add", "-b", branch, path, this.options.baseBranch]);
    const result = await this.options.runCommand(command);
    if (result.exitCode !== 0 && !/already exists/i.test(result.stderr)) {
      throw new GitOperationError("WORKTREE_CREATE_FAILED", redactSecrets(result.stderr));
    }
    return { path, branch, reused: result.exitCode !== 0 };
  }

  async commitAndPush(input: { worktreePath: string; branch: string; message: string }): Promise<{ pushed: true }> {
    const status = await this.options.runCommand(gitCommand(["-C", input.worktreePath, "status", "--porcelain"]));
    if (status.exitCode !== 0) {
      throw new GitOperationError("WORKTREE_STATUS_FAILED", redactSecrets(status.stderr));
    }
    if (status.stdout.trim().length === 0) {
      throw new GitOperationError("WORKTREE_NO_CHANGES", "WORKTREE_NO_CHANGES");
    }

    for (const command of [
      gitCommand(["-C", input.worktreePath, "add", "-A"]),
      gitCommand(["-C", input.worktreePath, "commit", "-m", input.message]),
      gitCommand(["-C", input.worktreePath, "push", "origin", input.branch]),
    ]) {
      const result = await this.options.runCommand(command);
      if (result.exitCode !== 0) {
        throw new GitOperationError("WORKTREE_GIT_FAILED", redactSecrets(result.stderr));
      }
    }

    return { pushed: true };
  }
}

export function createIssueWorktreeCommandPlan(input: {
  projectRoot: string;
  worktreePath: string;
  branch: string;
  baseBranch: string;
}): GitCommand[] {
  return [gitCommand(["-C", input.projectRoot, "worktree", "add", "-b", input.branch, input.worktreePath, input.baseBranch])];
}

export function sanitizeSlug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "issue";
}

function gitCommand(args: string[]): GitCommand {
  const spec = commandSpec("git", args);
  const [command, ...safeArgs] = spec.argv;
  return { command, args: safeArgs };
}
