import { readFileSync } from "node:fs";
import { parseYamlSubset } from "../config/load-config.ts";

export interface RetryPolicy {
  max_attempts: number;
  backoff_seconds: number[];
}

export interface RoleDefinition {
  run_mode: string;
  agent: string;
  model?: string;
  load_skills: string[];
  artifact?: string;
  timeout_seconds: number;
  retry_policy?: RetryPolicy;
}

export interface StageDefinition {
  lifecycle_state: string;
  role: string;
  on_success?: string;
  on_pass?: string;
  on_blocked?: string;
  on_blocked_transient?: string;
  on_failed_retryable?: string;
  on_failed_terminal?: string;
  on_fail_retryable?: string;
  on_fail_terminal?: string;
}

export interface WorkflowDefinition {
  id: string;
  version: string;
  roles: Record<string, RoleDefinition>;
  stages: Record<string, StageDefinition>;
}

export interface WorkflowOverrides {
  roles?: Record<string, Partial<RoleDefinition>>;
}

export function loadWorkflow(path: string): WorkflowDefinition {
  const parsed = parseYamlSubset(readFileSync(path, "utf8"));
  const workflow = getRecord(parsed, "workflow");
  return validateWorkflow(workflow);
}

export function validateWorkflow(value: unknown): WorkflowDefinition {
  const workflow = getRecordValue(value);
  const id = stringValue(workflow.id, "workflow.id");
  const version = stringValue(workflow.version, "workflow.version");
  const roles = getRecordValue(workflow.roles, "workflow.roles");
  const stages = getRecordValue(workflow.stages, "workflow.stages");

  const normalizedRoles: Record<string, RoleDefinition> = {};
  for (const [name, role] of Object.entries(roles)) {
    const roleRecord = getRecordValue(role, `workflow.roles.${name}`);
    normalizedRoles[name] = {
      run_mode: stringValue(roleRecord.run_mode, `workflow.roles.${name}.run_mode`),
      agent: stringValue(roleRecord.agent, `workflow.roles.${name}.agent`),
      model: optionalStringValue(roleRecord.model),
      load_skills: stringArrayValue(roleRecord.load_skills, `workflow.roles.${name}.load_skills`),
      artifact: optionalStringValue(roleRecord.artifact),
      timeout_seconds: numberValue(roleRecord.timeout_seconds, `workflow.roles.${name}.timeout_seconds`),
      retry_policy: normalizeRetryPolicy(roleRecord.retry_policy, `workflow.roles.${name}.retry_policy`),
    };
  }

  const normalizedStages: Record<string, StageDefinition> = {};
  for (const [name, stage] of Object.entries(stages)) {
    const stageRecord = getRecordValue(stage, `workflow.stages.${name}`);
    const role = stringValue(stageRecord.role, `workflow.stages.${name}.role`);
    if (!normalizedRoles[role]) {
      throw new Error(`workflow.stages.${name}.role references unknown role ${role}`);
    }
    normalizedStages[name] = {
      lifecycle_state: stringValue(stageRecord.lifecycle_state, `workflow.stages.${name}.lifecycle_state`),
      role,
      on_success: optionalStringValue(stageRecord.on_success),
      on_pass: optionalStringValue(stageRecord.on_pass),
      on_blocked: optionalStringValue(stageRecord.on_blocked),
      on_blocked_transient: optionalStringValue(stageRecord.on_blocked_transient),
      on_failed_retryable: optionalStringValue(stageRecord.on_failed_retryable),
      on_failed_terminal: optionalStringValue(stageRecord.on_failed_terminal),
      on_fail_retryable: optionalStringValue(stageRecord.on_fail_retryable),
      on_fail_terminal: optionalStringValue(stageRecord.on_fail_terminal),
    };
  }

  return {
    id,
    version,
    roles: normalizedRoles,
    stages: normalizedStages,
  };
}

export function resolveWorkflowRoles(
  workflow: WorkflowDefinition,
  overrides?: WorkflowOverrides,
): Record<string, RoleDefinition> {
  const roles = structuredClone(workflow.roles) as Record<string, RoleDefinition>;

  for (const [roleName, override] of Object.entries(overrides?.roles ?? {})) {
    if (!roles[roleName]) {
      continue;
    }
    roles[roleName] = {
      ...roles[roleName],
      ...override,
      load_skills: override.load_skills ?? roles[roleName].load_skills,
      retry_policy: override.retry_policy ?? roles[roleName].retry_policy,
    };
  }

  return roles;
}

function normalizeRetryPolicy(value: unknown, field: string): RetryPolicy | undefined {
  if (value === undefined) {
    return undefined;
  }
  const record = getRecordValue(value, field);
  return {
    max_attempts: numberValue(record.max_attempts, `${field}.max_attempts`),
    backoff_seconds: numberArrayValue(record.backoff_seconds, `${field}.backoff_seconds`),
  };
}

function getRecord(value: unknown, key: string): Record<string, unknown> {
  const record = getRecordValue(value);
  return getRecordValue(record[key], key);
}

function getRecordValue(value: unknown, field = "value"): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${field} must be a mapping`);
  }
  return value as Record<string, unknown>;
}

function stringValue(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`${field} must be a non-empty string`);
  }
  return value;
}

function optionalStringValue(value: unknown): string | undefined {
  return value === undefined ? undefined : stringValue(value, "optional string");
}

function numberValue(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`${field} must be a number`);
  }
  return value;
}

function stringArrayValue(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
    throw new Error(`${field} must be an array of strings`);
  }
  return value;
}

function numberArrayValue(value: unknown, field: string): number[] {
  if (!Array.isArray(value) || !value.every((item) => typeof item === "number")) {
    throw new Error(`${field} must be an array of numbers`);
  }
  return value;
}
