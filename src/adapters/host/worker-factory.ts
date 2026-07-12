import {
  isProductionHostName,
  piManagedHostCapabilities,
  type ManagedHostCapabilityName,
  type ProductionHostName,
} from "./capabilities.ts";
import type { ManagedAgentHostAdapter } from "./managed-agent.ts";
import type { SoftwareDevWorker } from "../../orchestrator/software-dev-driver.ts";

export const MANAGED_WORKFLOW_V3_REQUIRED_CAPABILITIES = [
  "durable_session",
  "fork_child",
  "resume_session",
  "abort_run",
  "structured_decision",
  "parallel_children",
] as const satisfies readonly ManagedHostCapabilityName[];

export const managedWorkflowV3RequiredCapabilities = MANAGED_WORKFLOW_V3_REQUIRED_CAPABILITIES;

export function assertManagedWorkflowHostReady(input: {
  workflowVersion: string;
  host: ProductionHostName;
  capabilities: readonly ManagedHostCapabilityName[];
  required: readonly ManagedHostCapabilityName[];
}): void {
  if (input.workflowVersion !== "3.0") return;
  if (input.host !== "pi") throw new Error("MANAGED_AGENT_HOST_NOT_QUALIFIED: workflow 3.0 currently requires pi");
  const missing = input.required.filter((capability) => !input.capabilities.includes(capability));
  if (missing.length > 0) throw new Error(`MANAGED_AGENT_HOST_CAPABILITY_MISSING: ${missing.join(",")}`);
}

export class HostWorkerFactory {
  readonly input: {
    defaultHost: ProductionHostName;
    workflowVersion: string;
    roleOverrides: Record<string, Record<string, unknown>>;
    codexWorker: () => SoftwareDevWorker;
    opencodeWorker: () => SoftwareDevWorker;
    piWorker?: () => SoftwareDevWorker;
    piManagedAgent?: () => ManagedAgentHostAdapter;
  };

  constructor(input: {
    defaultHost: ProductionHostName;
    workflowVersion?: string;
    roleOverrides: Record<string, Record<string, unknown>>;
    codexWorker: () => SoftwareDevWorker;
    opencodeWorker: () => SoftwareDevWorker;
    piWorker?: () => SoftwareDevWorker;
    piManagedAgent?: () => ManagedAgentHostAdapter;
  }) {
    this.input = {
      ...input,
      workflowVersion: input.workflowVersion ?? "2.0",
    };
  }

  resolveHostForRole(roleName: string): ProductionHostName {
    const override = this.input.roleOverrides[roleName]?.host_adapter;
    const host = typeof override === "string" ? override : this.input.defaultHost;
    if (!isProductionHostName(host)) {
      throw new Error(`HOST_ADAPTER_UNKNOWN: ${host}`);
    }
    return host;
  }

  workerForRole(roleName: string): SoftwareDevWorker {
    const host = this.resolveHostForRole(roleName);
    assertManagedWorkflowHostReady({
      workflowVersion: this.input.workflowVersion,
      host,
      capabilities: host === "pi" ? piManagedHostCapabilities : [],
      required: MANAGED_WORKFLOW_V3_REQUIRED_CAPABILITIES,
    });
    if (host === "pi") {
      if (this.input.piWorker) return this.input.piWorker();
      throw new Error("HOST_ADAPTER_NOT_CONFIGURED: pi worker is not configured");
    }
    if (host === "opencode") return this.input.opencodeWorker();
    return this.input.codexWorker();
  }

  managedAgentForRole(roleName: string): ManagedAgentHostAdapter {
    const host = this.resolveHostForRole(roleName);
    const adapter = host === "pi" ? this.input.piManagedAgent?.() : undefined;
    assertManagedWorkflowHostReady({
      workflowVersion: this.input.workflowVersion,
      host,
      capabilities: adapter?.capabilities() ?? [],
      required: MANAGED_WORKFLOW_V3_REQUIRED_CAPABILITIES,
    });
    if (adapter) return adapter;
    throw new Error(`HOST_ADAPTER_NOT_CONFIGURED: ${host} managed agent is not configured`);
  }
}
