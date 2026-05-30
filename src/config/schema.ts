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
    hostAdapter: string;
    developmentCapacity: number;
    releaseCapacity: number;
    heartbeatIntervalSeconds: number;
    leaseTimeoutSeconds: number;
    childTimeoutSeconds: number;
    autoRelease: boolean;
    sessionScope: "stage_root";
  };
  workflow: {
    package: string;
    id: string;
    version: string;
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
  };
  git: {
    baseBranch: string;
    worktreesDir: string;
    syncWorktreeDir: string;
  };
  policy: {
    githubSyncBlocksLifecycle: boolean;
    quarantineRequiresOperator: boolean;
  };
}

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
  "policy.github_sync_blocks_lifecycle",
  "policy.quarantine_requires_operator",
];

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

  return {
    schemaVersion: stringField(value, "schema_version"),
    project: {
      name: stringField(value, "project.name"),
      root: stringField(value, "project.root"),
    },
    runtime: {
      dbPath: stringField(value, "runtime.db_path"),
      hostAdapter: stringField(value, "runtime.host_adapter"),
      developmentCapacity: numberField(value, "runtime.development_capacity"),
      releaseCapacity: numberField(value, "runtime.release_capacity"),
      heartbeatIntervalSeconds: numberField(value, "runtime.heartbeat_interval_seconds"),
      leaseTimeoutSeconds: numberField(value, "runtime.lease_timeout_seconds"),
      childTimeoutSeconds: numberField(value, "runtime.child_timeout_seconds"),
      autoRelease: booleanField(value, "runtime.auto_release"),
      sessionScope,
    },
    workflow: {
      package: stringField(value, "workflow.package"),
      id: stringField(value, "workflow.id"),
      version: stringField(value, "workflow.version"),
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
    },
    git: {
      baseBranch: stringField(value, "git.base_branch"),
      worktreesDir: stringField(value, "git.worktrees_dir"),
      syncWorktreeDir: stringField(value, "git.sync_worktree_dir"),
    },
    policy: {
      githubSyncBlocksLifecycle: booleanField(value, "policy.github_sync_blocks_lifecycle"),
      quarantineRequiresOperator: booleanField(value, "policy.quarantine_requires_operator"),
    },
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

function stringField(value: unknown, field: string): string {
  const fieldValue = getConfigValue(value, field);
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

function booleanField(value: unknown, field: string): boolean {
  const fieldValue = getConfigValue(value, field);
  if (typeof fieldValue !== "boolean") {
    throw new Error(`${field} must be a boolean`);
  }
  return fieldValue;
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
