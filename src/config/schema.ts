import { isProductionHostName, type ProductionHostName } from "../adapters/host/capabilities.ts";

export const ALLOWED_BOOTSTRAP_ENV = [
  "NORTHSTAR_CONFIG",
  "NORTHSTAR_PROJECT_ROOT",
  "NORTHSTAR_DEBUG",
];

export interface RuntimeConfig {
  schemaVersion: string;
  project: {
    name: string;
    root: string;
  };
  runtime: {
    dbPath: string;
    hostAdapter: HostAdapterName;
    developmentCapacity: number;
    releaseCapacity: number;
    heartbeatIntervalSeconds: number;
    leaseTimeoutSeconds: number;
    childTimeoutSeconds: number;
    watchLockStaleSeconds: number;
    maxRecoveryAttempts: number;
    autoRelease: boolean;
    sessionScope: "stage_root";
    managedAgents: ManagedAgentsRuntimeConfig;
  };
  workflow: {
    package: string;
    id: string;
    version: string;
    domain?: string;
    path?: string;
  };
  workflowOverrides?: {
    roles?: Record<string, Record<string, unknown>>;
  };
  github: {
    repo: string;
    intake: {
      enabled: boolean;
      label: string;
    };
    sync: {
      enabled: boolean;
      retryBackoffSeconds: number[];
    };
    project?: {
      enabled: boolean;
      projectId?: string;
      fields?: Record<string, string>;
    };
  };
  git: {
    baseBranch: string;
    worktreesDir: string;
    syncWorktreeDir: string;
  };
  cleanup: {
    completedWorktrees: "archive" | "delete" | "keep";
    keepLast: number;
    failedOrQuarantined: "keep" | "archive";
  };
  policy: {
    githubSyncBlocksLifecycle: boolean;
    quarantineRequiresOperator: boolean;
  };
  credentials?: {
    github: {
      tokenEnv: string;
      allowGhTokenFallback: boolean;
    };
    hostSdk: {
      codex: { mode: "sdk_default" };
      opencode: { mode: "sdk_default" };
      pi: { mode: "sdk_default" };
    };
  };
}

export interface ManagedAgentsRuntimeConfig {
  enabled: boolean;
  maxActiveRoots: number;
  maxActiveChildren: number;
  defaultMaxParallelPerRoot: number;
  defaultMaxTasksPerRoot: number;
  defaultMaxSubagentDepth: number;
  defaultMaxCorrectionRounds: number;
  decisionRetryAttempts: number;
  resumePolicy: "preferred";
  compactBeforeReplace: boolean;
}

export type HostAdapterName = ProductionHostName;

const requiredFields = [
  "schema_version",
  "project.name",
  "project.root",
  "runtime.db_path",
  "runtime.host_adapter",
  "runtime.development_capacity",
  "runtime.release_capacity",
  "runtime.heartbeat_interval_seconds",
  "runtime.lease_timeout_seconds",
  "runtime.child_timeout_seconds",
  "runtime.watch_lock_stale_seconds",
  "runtime.max_recovery_attempts",
  "runtime.auto_release",
  "runtime.session_scope",
  "workflow.package",
  "workflow.id",
  "workflow.version",
  "github.repo",
  "github.intake.enabled",
  "github.intake.label",
  "github.sync.enabled",
  "github.sync.retry_backoff_seconds",
  "git.base_branch",
  "git.worktrees_dir",
  "git.sync_worktree_dir",
  "cleanup.completed_worktrees",
  "cleanup.keep_last",
  "cleanup.failed_or_quarantined",
  "policy.github_sync_blocks_lifecycle",
  "policy.quarantine_requires_operator",
];

const DEFAULT_MANAGED_AGENTS: ManagedAgentsRuntimeConfig = {
  enabled: true,
  maxActiveRoots: 2,
  maxActiveChildren: 8,
  defaultMaxParallelPerRoot: 4,
  defaultMaxTasksPerRoot: 8,
  defaultMaxSubagentDepth: 1,
  defaultMaxCorrectionRounds: 3,
  decisionRetryAttempts: 2,
  resumePolicy: "preferred",
  compactBeforeReplace: true,
};
const MAX_MANAGED_AGENT_INTEGER = 1024;

export function validateRuntimeConfig(value: unknown): RuntimeConfig {
  const missing = requiredFields.filter((field) => getConfigValue(value, field) === undefined);
  if (missing.length > 0) {
    throw new Error(`Missing required config fields: ${missing.join(", ")}`);
  }

  const retryBackoffSeconds = getConfigValue(value, "github.sync.retry_backoff_seconds");
  if (!Array.isArray(retryBackoffSeconds) || !retryBackoffSeconds.every((item) => typeof item === "number")) {
    throw new Error("github.sync.retry_backoff_seconds must be an array of numbers");
  }

  const sessionScope = stringField(value, "runtime.session_scope");
  if (sessionScope !== "stage_root") {
    throw new Error("runtime.session_scope must be stage_root");
  }
  const hostAdapter = stringField(value, "runtime.host_adapter");
  if (!isProductionHostName(hostAdapter)) {
    throw new Error("runtime.host_adapter must be codex, opencode, or pi");
  }

  return {
    schemaVersion: stringField(value, "schema_version"),
    project: {
      name: stringField(value, "project.name"),
      root: stringField(value, "project.root"),
    },
    runtime: {
      dbPath: stringField(value, "runtime.db_path"),
      hostAdapter,
      developmentCapacity: numberField(value, "runtime.development_capacity"),
      releaseCapacity: numberField(value, "runtime.release_capacity"),
      heartbeatIntervalSeconds: numberField(value, "runtime.heartbeat_interval_seconds"),
      leaseTimeoutSeconds: numberField(value, "runtime.lease_timeout_seconds"),
      childTimeoutSeconds: numberField(value, "runtime.child_timeout_seconds"),
      watchLockStaleSeconds: nonNegativeIntegerField(value, "runtime.watch_lock_stale_seconds"),
      maxRecoveryAttempts: nonNegativeIntegerField(value, "runtime.max_recovery_attempts"),
      autoRelease: booleanField(value, "runtime.auto_release"),
      sessionScope,
      managedAgents: normalizeManagedAgents(value),
    },
    workflow: {
      package: stringField(value, "workflow.package"),
      id: stringField(value, "workflow.id"),
      version: stringField(value, "workflow.version"),
      domain: optionalStringField(value, "workflow.domain"),
      path: optionalStringField(value, "workflow.path"),
    },
    workflowOverrides: normalizeWorkflowOverrides(getConfigValue(value, "workflow_overrides")),
    github: {
      repo: stringField(value, "github.repo"),
      intake: {
        enabled: booleanField(value, "github.intake.enabled"),
        label: stringField(value, "github.intake.label"),
      },
      sync: {
        enabled: booleanField(value, "github.sync.enabled"),
        retryBackoffSeconds,
      },
      project: normalizeGithubProject(getConfigValue(value, "github.project")),
    },
    git: {
      baseBranch: stringField(value, "git.base_branch"),
      worktreesDir: stringField(value, "git.worktrees_dir"),
      syncWorktreeDir: stringField(value, "git.sync_worktree_dir"),
    },
    cleanup: {
      completedWorktrees: enumField(value, "cleanup.completed_worktrees", ["archive", "delete", "keep"] as const),
      keepLast: nonNegativeIntegerField(value, "cleanup.keep_last"),
      failedOrQuarantined: enumField(value, "cleanup.failed_or_quarantined", ["keep", "archive"] as const),
    },
    policy: {
      githubSyncBlocksLifecycle: booleanField(value, "policy.github_sync_blocks_lifecycle"),
      quarantineRequiresOperator: booleanField(value, "policy.quarantine_requires_operator"),
    },
    credentials: normalizeCredentials(value),
  };
}

function normalizeWorkflowOverrides(value: unknown): RuntimeConfig["workflowOverrides"] {
  if (value === undefined) {
    return undefined;
  }
  if (!isRecord(value)) {
    throw new Error("workflow_overrides must be a mapping");
  }
  return value as RuntimeConfig["workflowOverrides"];
}

function normalizeManagedAgents(value: unknown): ManagedAgentsRuntimeConfig {
  const managedAgents = {
    enabled: booleanFieldOrDefault(value, "runtime.managed_agents.enabled", DEFAULT_MANAGED_AGENTS.enabled),
    maxActiveRoots: positiveBoundedIntegerField(value, "runtime.managed_agents.max_active_roots", DEFAULT_MANAGED_AGENTS.maxActiveRoots),
    maxActiveChildren: positiveBoundedIntegerField(value, "runtime.managed_agents.max_active_children", DEFAULT_MANAGED_AGENTS.maxActiveChildren),
    defaultMaxParallelPerRoot: positiveBoundedIntegerField(
      value,
      "runtime.managed_agents.default_max_parallel_per_root",
      DEFAULT_MANAGED_AGENTS.defaultMaxParallelPerRoot,
    ),
    defaultMaxTasksPerRoot: positiveBoundedIntegerField(
      value,
      "runtime.managed_agents.default_max_tasks_per_root",
      DEFAULT_MANAGED_AGENTS.defaultMaxTasksPerRoot,
    ),
    defaultMaxSubagentDepth: positiveBoundedIntegerField(
      value,
      "runtime.managed_agents.default_max_subagent_depth",
      DEFAULT_MANAGED_AGENTS.defaultMaxSubagentDepth,
    ),
    defaultMaxCorrectionRounds: positiveBoundedIntegerField(
      value,
      "runtime.managed_agents.default_max_correction_rounds",
      DEFAULT_MANAGED_AGENTS.defaultMaxCorrectionRounds,
    ),
    decisionRetryAttempts: positiveBoundedIntegerField(
      value,
      "runtime.managed_agents.decision_retry_attempts",
      DEFAULT_MANAGED_AGENTS.decisionRetryAttempts,
    ),
    resumePolicy: enumFieldOrDefault(
      value,
      "runtime.managed_agents.resume_policy",
      DEFAULT_MANAGED_AGENTS.resumePolicy,
      ["preferred"] as const,
    ),
    compactBeforeReplace: booleanFieldOrDefault(
      value,
      "runtime.managed_agents.compact_before_replace",
      DEFAULT_MANAGED_AGENTS.compactBeforeReplace,
    ),
  };

  if (managedAgents.defaultMaxParallelPerRoot > managedAgents.maxActiveChildren) {
    throw new Error("default_max_parallel_per_root must be <= runtime.managed_agents.max_active_children");
  }

  return managedAgents;
}

function stringField(value: unknown, field: string): string {
  const fieldValue = getConfigValue(value, field);
  if (typeof fieldValue !== "string" || fieldValue.length === 0) {
    throw new Error(`${field} must be a non-empty string`);
  }
  return fieldValue;
}

function optionalStringField(value: unknown, field: string): string | undefined {
  const fieldValue = getConfigValue(value, field);
  if (fieldValue === undefined) {
    return undefined;
  }
  if (typeof fieldValue !== "string" || fieldValue.length === 0) {
    throw new Error(`${field} must be a non-empty string`);
  }
  return fieldValue;
}

function numberField(value: unknown, field: string): number {
  const fieldValue = getConfigValue(value, field);
  if (typeof fieldValue !== "number" || !Number.isFinite(fieldValue)) {
    throw new Error(`${field} must be a finite number`);
  }
  return fieldValue;
}

function nonNegativeIntegerField(value: unknown, field: string): number {
  const fieldValue = getConfigValue(value, field);
  if (!Number.isInteger(fieldValue) || (fieldValue as number) < 0) {
    throw new Error(`${field} must be a non-negative integer`);
  }
  return fieldValue as number;
}

function positiveBoundedIntegerField(value: unknown, field: string, defaultValue: number): number {
  const fieldValue = getConfigValue(value, field);
  if (fieldValue === undefined) {
    return defaultValue;
  }
  if (!Number.isInteger(fieldValue) || (fieldValue as number) < 1 || (fieldValue as number) > MAX_MANAGED_AGENT_INTEGER) {
    throw new Error(`${field} must be a positive integer <= ${MAX_MANAGED_AGENT_INTEGER}`);
  }
  return fieldValue as number;
}

function enumField<T extends string>(value: unknown, field: string, allowed: readonly T[]): T {
  const fieldValue = stringField(value, field);
  if (!(allowed as readonly string[]).includes(fieldValue)) {
    throw new Error(`${field} must be ${allowed.slice(0, -1).join(", ")}, or ${allowed.at(-1)}`);
  }
  return fieldValue as T;
}

function enumFieldOrDefault<T extends string>(value: unknown, field: string, defaultValue: T, allowed: readonly T[]): T {
  const fieldValue = getConfigValue(value, field);
  if (fieldValue === undefined) {
    return defaultValue;
  }
  if (typeof fieldValue !== "string" || !(allowed as readonly string[]).includes(fieldValue)) {
    throw new Error(`${field} must be ${allowed.slice(0, -1).join(", ")}, or ${allowed.at(-1)}`);
  }
  return fieldValue as T;
}

function booleanField(value: unknown, field: string): boolean {
  const fieldValue = getConfigValue(value, field);
  if (typeof fieldValue !== "boolean") {
    throw new Error(`${field} must be a boolean`);
  }
  return fieldValue;
}

function booleanFieldOrDefault(value: unknown, field: string, defaultValue: boolean): boolean {
  const fieldValue = getConfigValue(value, field);
  if (fieldValue === undefined) {
    return defaultValue;
  }
  if (typeof fieldValue !== "boolean") {
    throw new Error(`${field} must be a boolean`);
  }
  return fieldValue;
}

function stringFieldOrDefault(value: unknown, field: string, defaultValue: string): string {
  const fieldValue = getConfigValue(value, field);
  if (fieldValue === undefined) {
    return defaultValue;
  }
  if (typeof fieldValue !== "string" || fieldValue.length === 0) {
    throw new Error(`${field} must be a non-empty string`);
  }
  return fieldValue;
}

function normalizeGithubProject(value: unknown): RuntimeConfig["github"]["project"] {
  if (value === undefined) {
    return undefined;
  }
  if (!isRecord(value)) {
    throw new Error("github.project must be a mapping");
  }
  const enabled = booleanField({ github: { project: value } }, "github.project.enabled");
  const projectId = optionalStringField({ github: { project: value } }, "github.project.project_id");
  const fields = getConfigValue({ github: { project: value } }, "github.project.fields");
  if (fields !== undefined && !isStringRecord(fields)) {
    throw new Error("github.project.fields must be a string mapping");
  }
  return {
    enabled,
    ...(projectId === undefined ? {} : { projectId }),
    ...(fields === undefined ? {} : { fields }),
  };
}

function normalizeCredentials(value: unknown): RuntimeConfig["credentials"] {
  return {
    github: {
      tokenEnv: stringFieldOrDefault(value, "credentials.github.token_env", "GITHUB_TOKEN"),
      allowGhTokenFallback: booleanFieldOrDefault(value, "credentials.github.allow_gh_token_fallback", false),
    },
    hostSdk: {
      codex: { mode: normalizeSdkMode(value, "credentials.host_sdk.codex.mode") },
      opencode: { mode: normalizeSdkMode(value, "credentials.host_sdk.opencode.mode") },
      pi: { mode: normalizeSdkMode(value, "credentials.host_sdk.pi.mode") },
    },
  };
}

function normalizeSdkMode(value: unknown, field: string): "sdk_default" {
  const mode = stringFieldOrDefault(value, field, "sdk_default");
  if (mode !== "sdk_default") {
    throw new Error(`${field} must be sdk_default`);
  }
  return mode;
}

function getConfigValue(value: unknown, field: string): unknown {
  const parts = field.split(".");
  let cursor: unknown = value;

  for (const part of parts) {
    if (!isRecord(cursor)) {
      return undefined;
    }

    const camelPart = snakeToCamel(part);
    cursor = cursor[part] ?? cursor[camelPart];
  }

  return cursor;
}

function snakeToCamel(value: string): string {
  return value.replace(/_([a-z])/g, (_match, letter: string) => letter.toUpperCase());
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return isRecord(value) && Object.values(value).every((item) => typeof item === "string");
}
