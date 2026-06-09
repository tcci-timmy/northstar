import { resolveWorkspaceDirectory } from "./workspace-directory.ts";

export interface WorkerRunContextInput {
  input: {
    timeout_ms?: number;
    worktree_path?: string;
  };
  fallbackTimeoutMs: number;
  defaultWorkingDirectory: string;
  useWorktreePath: boolean;
}

export async function resolveWorkerRunContext(input: WorkerRunContextInput): Promise<{
  timeoutMs: number;
  workingDirectory: string;
}> {
  const timeoutMs = input.input.timeout_ms ?? input.fallbackTimeoutMs;
  const workingDirectory = input.useWorktreePath
    ? await resolveWorkspaceDirectory(input.input.worktree_path, input.defaultWorkingDirectory)
    : input.defaultWorkingDirectory;
  return { timeoutMs, workingDirectory };
}

export async function withExecutionTimeout<T>(input: {
  operation: Promise<T>;
  timeoutMs: number;
  timeoutMessage: string;
  onTimeout?: () => void;
}): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      input.operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          try {
            input.onTimeout?.();
          } catch {
            // Cleanup should not mask timeout failure.
          }
          reject(new Error(input.timeoutMessage));
        }, input.timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
