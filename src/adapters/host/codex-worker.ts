import type {
  SoftwareDevReleaseInput,
  SoftwareDevVerificationInput,
  SoftwareDevWorker,
  SoftwareDevWorkerInput,
  SoftwareDevWorkerResult,
} from "../../orchestrator/software-dev-driver.ts";
import { buildCapabilityReport } from "./capabilities.ts";
import { codexLoader } from "./sdk-loaders.ts";

export class CodexSdkSoftwareDevWorker implements SoftwareDevWorker {
  private readonly loader: () => Promise<unknown>;
  private readonly workingDirectory: string;
  private readonly implementationTimeoutMs: number;
  private readonly verificationTimeoutMs: number;

  constructor(options: {
    loader?: () => Promise<unknown>;
    workingDirectory: string;
    implementationTimeoutMs?: number;
    verificationTimeoutMs?: number;
  }) {
    this.loader = options.loader ?? codexLoader;
    this.workingDirectory = options.workingDirectory;
    this.implementationTimeoutMs = options.implementationTimeoutMs ?? 300_000;
    this.verificationTimeoutMs = options.verificationTimeoutMs ?? 180_000;
  }

  async runImplementation(input: SoftwareDevWorkerInput): Promise<SoftwareDevWorkerResult> {
    return await this.run("implement", input, this.implementationTimeoutMs, workspaceDirectory(input.worktree_path, this.workingDirectory));
  }

  async runVerification(input: SoftwareDevVerificationInput): Promise<SoftwareDevWorkerResult> {
    return await this.run("verify", input, this.verificationTimeoutMs, workspaceDirectory(input.worktree_path, this.workingDirectory));
  }

  async runRelease(input: SoftwareDevReleaseInput): Promise<SoftwareDevWorkerResult> {
    return await this.run("release", input, this.verificationTimeoutMs, workspaceDirectory(input.worktree_path, this.workingDirectory));
  }

  private async run(
    role: "implement" | "verify" | "release",
    input: SoftwareDevWorkerInput | SoftwareDevVerificationInput | SoftwareDevReleaseInput,
    fallbackTimeoutMs: number,
    workingDirectory = this.workingDirectory,
  ): Promise<SoftwareDevWorkerResult> {
    const timeoutMs = input.timeout_ms ?? fallbackTimeoutMs;
    const sdk = await this.loader();
    const Codex = (sdk as {
      Codex?: new () => {
        startThread(options: Record<string, unknown>): {
          id: string;
          run(prompt: string): Promise<{ finalResponse?: string }>;
        };
      };
    }).Codex;
    if (!Codex) {
      throw new Error("HOST_SDK_CONFIG_INVALID: @openai/codex-sdk does not export Codex");
    }

    const codex = new Codex();
    const root = codex.startThread({
      workingDirectory,
      skipGitRepoCheck: true,
      sandboxMode: "workspace-write",
      networkAccessEnabled: true,
      approvalPolicy: "never",
      modelReasoningEffort: "low",
    });
    await input.on_stream_session_started?.({
      stream_adapter: "codex",
      stream_session_id: root.id,
      stream_root_session_id: root.id,
      stream_child_run_id: `${root.id}:${role}`,
    });
    const turn = await withTimeout(root.run(input.prompt), timeoutMs, `CODEX_CREDENTIAL_MISSING: Codex ${role} worker timed out or could not authenticate`);
    return {
      root_session_id: root.id,
      child_run_id: `${root.id}:${role}`,
      session_id: root.id,
      final_response: turn.finalResponse ?? "",
      shell_fallbacks: 0,
      capability_report: buildCapabilityReport({
        host: "codex",
        unsupported: [
          ...(input.role?.agent ? ["agent" as const] : []),
          ...(input.role?.model ? ["model" as const] : []),
          ...((input.role?.load_skills.length ?? 0) > 0 ? ["load_skills" as const] : []),
        ],
      }),
    };
  }
}

function workspaceDirectory(worktreePath: string | undefined, fallback: string): string {
  if (!worktreePath || worktreePath.startsWith("agent-owned://")) return fallback;
  return worktreePath;
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
