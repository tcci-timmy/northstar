import { mkdir } from "node:fs/promises";
import { join } from "node:path";

export async function resolveWorkspaceDirectory(worktreePath: string | undefined, fallback: string): Promise<string> {
  if (!worktreePath) return fallback;
  if (!worktreePath.startsWith("agent-owned://")) return worktreePath;

  const directory = join(fallback, ".northstar", "runtime", "stage-roots", agentOwnedSlug(worktreePath));
  await mkdir(directory, { recursive: true }).catch(() => undefined);
  return directory;
}

function agentOwnedSlug(worktreePath: string): string {
  try {
    const url = new URL(worktreePath);
    return sanitizeSlug(url.pathname.split("/").filter(Boolean).at(-1) ?? "agent-owned");
  } catch {
    return sanitizeSlug(worktreePath.split("/").filter(Boolean).at(-1) ?? "agent-owned");
  }
}

function sanitizeSlug(value: string): string {
  return value
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    || "agent-owned";
}
