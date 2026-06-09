import { execFile } from "node:child_process";
import { access } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

import { ArtifactValidationError } from "../runtime/artifacts.ts";
import { redactSecrets } from "../runtime/redaction.ts";

export interface ReleaseCleanupVerifier {
  pathExists(path: string): Promise<boolean>;
  gitWorktreeListContainsPath(projectRoot: string, worktreePath: string): Promise<boolean>;
}

export async function validateReleaseCleanupSideEffects(input: {
  artifact: Record<string, unknown>;
  projectRoot?: string;
  releaseCleanupVerifier: ReleaseCleanupVerifier;
}): Promise<void> {
  if (input.artifact.status !== "completed") return;
  if (!input.projectRoot) return;

  const releasePayload = objectRecord(input.artifact.release, "release");
  const cleanup = objectRecord(releasePayload.worktree_cleanup, "release.worktree_cleanup");
  const cleanupPath = stringFieldRequired(cleanup.path, "release.worktree_cleanup.path");
  const resolvedCleanupPath = resolve(input.projectRoot, cleanupPath);
  const managedWorktreesRoot = resolve(input.projectRoot, ".northstar", "runtime", "worktrees");
  if (!isPathInside(managedWorktreesRoot, resolvedCleanupPath)) {
    throw new ArtifactValidationError(
      "ARTIFACT_FIELD_TYPE",
      "release.worktree_cleanup.path",
      "release worktree cleanup path must be inside the managed worktrees directory",
    );
  }

  if (await input.releaseCleanupVerifier.pathExists(resolvedCleanupPath)) {
    throw new ArtifactValidationError(
      "ARTIFACT_MERGE_NOT_CONFIRMED",
      "release.worktree_cleanup.removed",
      `release worktree cleanup was reported removed but path still exists: ${redactSecrets(resolvedCleanupPath)}`,
    );
  }

  if (await input.releaseCleanupVerifier.gitWorktreeListContainsPath(input.projectRoot, resolvedCleanupPath)) {
    throw new ArtifactValidationError(
      "ARTIFACT_MERGE_NOT_CONFIRMED",
      "release.worktree_cleanup.removed",
      `release worktree cleanup was reported removed but git worktree metadata still contains the path: ${redactSecrets(resolvedCleanupPath)}`,
    );
  }
}

export const defaultReleaseCleanupVerifier: ReleaseCleanupVerifier = {
  async pathExists(path: string): Promise<boolean> {
    try {
      await access(path);
      return true;
    } catch {
      return false;
    }
  },
  async gitWorktreeListContainsPath(projectRoot: string, worktreePath: string): Promise<boolean> {
    const result = await execFileResult("git", ["-C", projectRoot, "worktree", "list", "--porcelain"]);
    if (result.exitCode !== 0) {
      throw new ArtifactValidationError(
        "ARTIFACT_MERGE_NOT_CONFIRMED",
        "release.worktree_cleanup.removed",
        `could not verify git worktree cleanup metadata: ${redactSecrets(result.stderr || result.stdout)}`,
      );
    }
    return gitWorktreePorcelainContainsPath(result.stdout, worktreePath);
  },
};

function objectRecord(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new ArtifactValidationError("ARTIFACT_FIELD_TYPE", path, `${path} must be an object`);
  }
  return value as Record<string, unknown>;
}

function stringFieldRequired(value: unknown, path: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new ArtifactValidationError("ARTIFACT_FIELD_TYPE", path, `${path} must be a non-empty string`);
  }
  return value;
}

function execFileResult(command: string, args: string[]): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  return new Promise((resolveResult) => {
    execFile(command, args, { encoding: "utf8" }, (error, stdout, stderr) => {
      const exitCode = typeof (error as { code?: unknown } | null)?.code === "number"
        ? (error as { code: number }).code
        : error ? 1 : 0;
      resolveResult({ exitCode, stdout, stderr });
    });
  });
}

export function gitWorktreePorcelainContainsPath(stdout: string, worktreePath: string): boolean {
  const normalizedTarget = resolve(worktreePath);
  return String(stdout)
    .split(/\r?\n/)
    .some((line) => line.startsWith("worktree ") && resolve(line.slice("worktree ".length)) === normalizedTarget);
}

export function isPathInside(root: string, path: string): boolean {
  const resolvedRoot = resolve(root);
  const resolvedPath = resolve(path);
  const relativePath = relative(resolvedRoot, resolvedPath);
  return relativePath !== ""
    && relativePath !== ".."
    && !relativePath.startsWith(`..${sep}`)
    && !isAbsolute(relativePath);
}
