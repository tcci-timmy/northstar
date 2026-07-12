import { createHash } from "node:crypto";
import type { RuntimeConfig } from "../config/schema.ts";
import { SqliteControlPlaneStore } from "../runtime/store.ts";
import type { HostAdapter } from "../types/host.ts";
import type { ProductionHostName } from "../adapters/host/capabilities.ts";
import type { ManagedAgentHostAdapter } from "../adapters/host/managed-agent.ts";
import { loadWorkflow } from "../types/workflow.ts";
import type { WorkflowDefinition } from "../types/workflow.ts";
import { createProductionOrchestrator, type ProductionIssueSource, type ProductionObservability, type ProductionProgressReporter } from "./cycle.ts";
import type { DomainDriverRegistry } from "./domain-registry.ts";
import { createProductionDependencies, resolveProductionStorePath, type ProductionDependencyMetrics } from "./production-dependencies.ts";
import { ManagedStageSupervisor } from "./managed-stage-supervisor.ts";
import { buildSoftwareDevManagedChildPrompt, buildSoftwareDevManagedRootPrompt } from "./software-dev-driver.ts";
import { resolveProductionWorkflowPath } from "./workflow-path.ts";

export interface ProductionFactoryMetrics {
  production_cli_uses_registry: number;
  production_watch_uses_registry: number;
}

export function describeProductionComposition(input: {
  host: ProductionHostName;
  workflowVersion: string;
}): { execution: "managed_stage_supervisor" | "software_dev_worker"; host: ProductionHostName } {
  if (input.workflowVersion === "3.0") {
    if (input.host !== "pi") {
      throw new Error(`MANAGED_AGENT_HOST_NOT_QUALIFIED: workflow 3.0 requires pi, received ${input.host}`);
    }
    return { execution: "managed_stage_supervisor", host: input.host };
  }
  return { execution: "software_dev_worker", host: input.host };
}

export function createProductionOrchestratorFromFactory(input: {
  config: RuntimeConfig;
  store?: SqliteControlPlaneStore;
  host: HostAdapter;
  managedAgent?: ManagedAgentHostAdapter;
  registry: DomainDriverRegistry;
  workflowPath?: string;
  now?: () => string;
  usage?: "cli" | "watch";
  observability?: ProductionObservability;
  issueSource?: ProductionIssueSource;
  progress?: ProductionProgressReporter;
  cleanup?: {
    archiveManagedWorktree(input: { worktreePath: string; archivePath: string }): Promise<unknown>;
    deleteManagedWorktree(input: { worktreePath: string }): Promise<unknown>;
  };
}) {
  const workflowPath = resolveProductionWorkflowPath({
    config: input.config,
    workflowPath: input.workflowPath,
  });
  const workflow = loadWorkflow(workflowPath);
  const composition = describeProductionComposition({
    host: input.config.runtime.hostAdapter,
    workflowVersion: workflow.version,
  });
  const domain = input.registry.resolve({
    workflow,
    config: input.config,
    dependencies: {
      host: input.host,
    },
  });
  const metrics: ProductionFactoryMetrics = {
    production_cli_uses_registry: input.usage === "watch" ? 0 : 1,
    production_watch_uses_registry: input.usage === "watch" ? 1 : 0,
  };
  const store = input.store ?? SqliteControlPlaneStore.open(resolveProductionStorePath({
    projectRoot: input.config.project.root,
    dbPath: input.config.runtime.dbPath,
  }));
  const managedSupervisor = composition.execution === "managed_stage_supervisor"
    ? createManagedStageSupervisor({
        config: input.config,
        workflow,
        store,
        managedAgent: requiredManagedAgent(input.managedAgent),
        now: input.now ?? (() => new Date().toISOString()),
      })
    : undefined;

  return {
    orchestrator: createProductionOrchestrator({
      store,
      host: input.host,
      domain,
      managedSupervisor,
      workflowPath,
      now: input.now ?? (() => new Date().toISOString()),
      leaseTimeoutSeconds: input.config.runtime.leaseTimeoutSeconds,
      roleOverrides: input.config.workflowOverrides?.roles ?? {},
      observability: input.observability,
      projectId: input.config.github.project?.projectId,
      externalCompletionEnabled: input.config.github.sync.enabled,
      issueSource: input.issueSource,
      progress: input.progress,
      cleanupPolicy: input.config.cleanup,
      cleanup: input.cleanup,
      projectRoot: input.config.project.root,
      worktreesDir: input.config.git.worktreesDir,
    }),
    metrics,
    registry: input.registry,
  };
}

export async function createProductionOrchestratorFromDefaultFactory(input: {
  config: RuntimeConfig;
  store?: SqliteControlPlaneStore;
  workflowPath?: string;
  now?: () => string;
  usage?: "cli" | "watch";
  progress?: ProductionProgressReporter;
}) {
  const dependencies = await createProductionDependencies({
    config: input.config,
    usage: input.usage ?? "cli",
  });
  const built = createProductionOrchestratorFromFactory({
    ...input,
    host: dependencies.host,
    managedAgent: dependencies.managedAgent,
    registry: dependencies.registry,
    observability: input.config.github.sync.enabled ? dependencies.observability : undefined,
    issueSource: dependencies.issueIntake,
    cleanup: dependencies.cleanup,
  });
  return {
    ...built,
    dependencies,
    metrics: {
      ...built.metrics,
      ...dependencies.metrics,
    } as ProductionFactoryMetrics & ProductionDependencyMetrics,
  };
}

function createManagedStageSupervisor(input: {
  config: RuntimeConfig;
  workflow: WorkflowDefinition;
  store: SqliteControlPlaneStore;
  managedAgent: ManagedAgentHostAdapter;
  now: () => string;
}): ManagedStageSupervisor {
  const digests = managedWorkflowDigests(input.workflow);
  return new ManagedStageSupervisor({
    store: input.store,
    host: input.managedAgent,
    workflow: input.workflow,
    now: input.now,
    managedChildTimeoutSeconds: input.config.runtime.childTimeoutSeconds,
    leaseTimeoutSeconds: input.config.runtime.leaseTimeoutSeconds,
    maxActiveRoots: input.config.runtime.managedAgents.maxActiveRoots,
    workflowDigest: digests.workflowDigest,
    rootRoleDigests: digests.rootRoleDigests,
    profileDigests: digests.profileDigests,
    workingDirectory: input.config.project.root,
    rootPrompt: (_stage, role) => buildSoftwareDevManagedRootPrompt({
      acceptanceCriteria: ["Satisfy the locked issue acceptance criteria supplied in the stage context."],
      allowedProfiles: [...(role.delegation?.allowed_profiles ?? [])].sort(),
      runtimeLimits: {
        rootTimeoutSeconds: role.timeout_seconds,
        childTimeoutSeconds: input.config.runtime.childTimeoutSeconds,
        maxTasks: role.delegation?.max_tasks ?? 1,
        maxParallel: role.delegation?.max_parallel ?? 1,
        maxDepth: role.delegation?.max_depth ?? 1,
        decisionRetryAttempts: input.config.runtime.managedAgents.decisionRetryAttempts,
      },
      candidateArtifactKinds: role.artifact === undefined ? [] : [role.artifact],
    }),
    rootCorrectionPrompt: [
      "Correct the prior root_decision using only the persisted validation reasons.",
      "Submit exactly one northstar_stage_decision tool result matching the root_decision schema.",
    ].join("\n"),
    childPrompt: (task) => buildSoftwareDevManagedChildPrompt({
      taskId: task.task_id,
      stage: task.stage,
      profile: task.profile,
      objective: task.objective,
      readScope: task.read_scope,
      writeScope: task.write_scope,
      timeoutSeconds: task.timeout_seconds,
      acceptanceCriteria: ["Complete the assigned objective and provide bounded evidence references."],
    }),
    childCorrectionPrompt: (task) => buildSoftwareDevManagedChildPrompt({
      taskId: task.task_id,
      stage: task.stage,
      profile: task.profile,
      objective: task.objective,
      readScope: task.read_scope,
      writeScope: task.write_scope,
      timeoutSeconds: task.timeout_seconds,
      acceptanceCriteria: ["Correct the rejected task_result and provide bounded evidence references."],
    }),
    decisionRetryAttempts: input.config.runtime.managedAgents.decisionRetryAttempts,
  });
}

function managedWorkflowDigests(workflow: WorkflowDefinition): {
  workflowDigest: string;
  rootRoleDigests: Record<string, string>;
  profileDigests: Record<string, string>;
} {
  return {
    workflowDigest: sha256(workflow),
    rootRoleDigests: Object.fromEntries(Object.entries(workflow.roles)
      .filter(([, role]) => role.run_mode === "managed_root")
      .map(([name, role]) => [name, sha256(role)])),
    profileDigests: Object.fromEntries(Object.entries(workflow.agent_profiles ?? {})
      .map(([name, profile]) => [name, sha256(profile)])),
  };
}

function sha256(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(canonicalValue(value))).digest("hex");
}

function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, nested]) => [key, canonicalValue(nested)]));
  }
  return value;
}

function requiredManagedAgent(adapter: ManagedAgentHostAdapter | undefined): ManagedAgentHostAdapter {
  if (!adapter) throw new Error("HOST_ADAPTER_NOT_CONFIGURED: pi managed agent is not configured");
  return adapter;
}
