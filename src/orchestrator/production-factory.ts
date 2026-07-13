import { createHash } from "node:crypto";
import { resolve } from "node:path";
import type { RuntimeConfig } from "../config/schema.ts";
import { SqliteControlPlaneStore } from "../runtime/store.ts";
import type { HostAdapter } from "../types/host.ts";
import type { ProductionHostName } from "../adapters/host/capabilities.ts";
import type { ManagedAgentHostAdapter } from "../adapters/host/managed-agent.ts";
import { loadWorkflow } from "../types/workflow.ts";
import type { WorkflowDefinition } from "../types/workflow.ts";
import type { IssueSnapshot } from "../types/control-plane.ts";
import type { ManagedTask } from "../types/managed-agent.ts";
import { createProductionOrchestrator, type ProductionIssueSource, type ProductionObservability, type ProductionProgressReporter } from "./cycle.ts";
import type { DomainDriverRegistry } from "./domain-registry.ts";
import { createProductionDependencies, resolveProductionStorePath, type ProductionDependencyMetrics } from "./production-dependencies.ts";
import { ManagedStageSupervisor } from "./managed-stage-supervisor.ts";
import { buildSoftwareDevManagedChildPrompt, buildSoftwareDevManagedRootPrompt } from "./software-dev-driver.ts";
import { softwareDevIssueSlug, type ManagedSoftwareDevExecutionContext } from "./software-dev-contract.ts";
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
    rootPrompt: (_stage, role, snapshot, stageWorkspacePath) => buildSoftwareDevManagedRootPrompt({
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
      executionContext: managedSoftwareDevExecutionContext({
        config: input.config,
        workflow: input.workflow,
        snapshot,
        role,
        stageWorkspacePath,
      }),
    }),
    rootCorrectionPrompt: [
      "Correct the prior root_decision using only the persisted validation reasons.",
      "Submit exactly one northstar_stage_decision tool result matching the root_decision schema.",
    ].join("\n"),
    childPrompt: (task, snapshot) => buildSoftwareDevManagedChildPrompt({
      taskId: task.task_id,
      stage: task.stage,
      profile: task.profile,
      objective: task.objective,
      readScope: task.read_scope,
      writeScope: task.write_scope,
      timeoutSeconds: task.timeout_seconds,
      acceptanceCriteria: ["Complete the assigned objective and provide bounded evidence references."],
      executionContext: managedSoftwareDevExecutionContextForTask(input.config, input.workflow, snapshot, task),
    }),
    childCorrectionPrompt: (task, snapshot) => buildSoftwareDevManagedChildPrompt({
      taskId: task.task_id,
      stage: task.stage,
      profile: task.profile,
      objective: task.objective,
      readScope: task.read_scope,
      writeScope: task.write_scope,
      timeoutSeconds: task.timeout_seconds,
      acceptanceCriteria: ["Correct the rejected task_result and provide bounded evidence references."],
      executionContext: managedSoftwareDevExecutionContextForTask(input.config, input.workflow, snapshot, task),
    }),
    decisionRetryAttempts: input.config.runtime.managedAgents.decisionRetryAttempts,
  });
}

function managedSoftwareDevExecutionContextForTask(
  config: RuntimeConfig,
  workflow: WorkflowDefinition,
  snapshot: IssueSnapshot,
  task: ManagedTask,
): ManagedSoftwareDevExecutionContext {
  const stage = workflow.stages[task.stage];
  const role = stage && workflow.roles[stage.role];
  if (!role) throw new Error(`Managed task stage ${task.stage} has no role`);
  if (!task.workspace_path) throw new Error(`Managed task ${task.task_id} has no runtime workspace binding`);
  return managedSoftwareDevExecutionContext({
    config,
    workflow,
    snapshot,
    role,
    stageWorkspacePath: task.workspace_path,
    selectedProfile: task.profile,
  });
}

function managedSoftwareDevExecutionContext(input: {
  config: RuntimeConfig;
  workflow: WorkflowDefinition;
  snapshot: IssueSnapshot;
  role: WorkflowDefinition["roles"][string];
  stageWorkspacePath: string;
  selectedProfile?: string;
}): ManagedSoftwareDevExecutionContext {
  const packet = recordValue(input.snapshot.runtime_context_json.issue_packet);
  const issueNumber = integerValue(packet.issue_number) ?? integerValue(input.snapshot.issue_id.split(":").at(-1));
  if (issueNumber === undefined) throw new Error(`Issue ${input.snapshot.issue_id} has no numeric issue number`);
  const title = stringValue(packet.title) ?? "";
  const expectedBranch = stringValue(packet.branch) ?? `northstar/${issueNumber}`;
  const baseBranch = stringValue(packet.base_branch) ?? input.config.git.baseBranch;
  const authorizedProfiles = [...(input.role.delegation?.allowed_profiles ?? [])]
    .sort()
    .map((name) => profileCapability(input.workflow, name));
  const releaseOwner = Object.entries(input.workflow.roles)
    .find(([, role]) => role.artifact === "release_result")?.[0];
  return {
    issue: {
      id: input.snapshot.issue_id,
      number: issueNumber,
      ...(title ? { title } : {}),
      ...(stringValue(packet.source_url) ? { source_url: stringValue(packet.source_url) } : {}),
    },
    repository: {
      name: input.config.github.repo,
      url: `https://github.com/${input.config.github.repo}`,
      base_branch: baseBranch,
    },
    workspace: {
      project_root_path: input.config.project.root,
      stage_execution_directory: input.stageWorkspacePath,
      expected_branch: expectedBranch,
      issue_worktree_path_hint: resolve(
        input.config.project.root,
        input.config.git.worktreesDir,
        softwareDevIssueSlug(issueNumber, title),
      ),
    },
    authorized_profiles: authorizedProfiles,
    ...(input.selectedProfile ? { selected_profile: profileCapability(input.workflow, input.selectedProfile) } : {}),
    permissions: {
      release_mutations_allowed: input.role.artifact === "release_result",
      ...(releaseOwner ? { release_operations_owner: releaseOwner } : {}),
    },
  };
}

function profileCapability(workflow: WorkflowDefinition, name: string) {
  const profile = workflow.agent_profiles?.[name];
  if (!profile) throw new Error(`Managed profile ${name} not found`);
  return { name, tools: [...profile.tools].sort(), workspace_mode: profile.workspace_mode };
}

function recordValue(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function integerValue(value: unknown): number | undefined {
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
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
