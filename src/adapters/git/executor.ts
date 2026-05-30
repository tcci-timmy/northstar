export interface ProcessResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface GitCommand {
  command: string;
  args: string[];
}

export interface GitCommandRunner {
  (command: GitCommand): Promise<ProcessResult>;
}

export class GitOperationError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "GitOperationError";
    this.code = code;
  }
}
