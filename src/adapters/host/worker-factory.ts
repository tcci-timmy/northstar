import type { SoftwareDevWorker } from "../../orchestrator/software-dev-driver.ts";

export type ProductionHostName = "codex" | "opencode";

export class HostWorkerFactory {
  private readonly input: {
    defaultHost: ProductionHostName;
    roleOverrides: Record<string, Record<string, unknown>>;
    codexWorker: () => SoftwareDevWorker;
    opencodeWorker: () => SoftwareDevWorker;
  };

  constructor(input: {
    defaultHost: ProductionHostName;
    roleOverrides: Record<string, Record<string, unknown>>;
    codexWorker: () => SoftwareDevWorker;
    opencodeWorker: () => SoftwareDevWorker;
  }) {
    this.input = input;
  }

  resolveHostForRole(roleName: string): ProductionHostName {
    const override = this.input.roleOverrides[roleName]?.host_adapter;
    const host = typeof override === "string" ? override : this.input.defaultHost;
    if (host !== "codex" && host !== "opencode") {
      throw new Error(`HOST_ADAPTER_UNKNOWN: ${host}`);
    }
    return host;
  }

  workerForRole(roleName: string): SoftwareDevWorker {
    return this.resolveHostForRole(roleName) === "opencode"
      ? this.input.opencodeWorker()
      : this.input.codexWorker();
  }
}
