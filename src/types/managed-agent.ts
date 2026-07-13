export const managedHostCapabilityNames = [
  "durable_session",
  "fork_child",
  "resume_session",
  "abort_run",
  "structured_decision",
  "parallel_children",
  "session_inspection",
  "context_compaction",
] as const;
export type ManagedHostCapabilityName = typeof managedHostCapabilityNames[number];

export type WorkspaceMode = "read_only" | "isolated_worktree" | "release_root";

export interface AgentProfileDefinition {
  model: string;
  tools: string[];
  workspace_mode: WorkspaceMode;
  load_skills?: string[];
}

export interface DelegationPolicyDefinition {
  strategy: "root_planned";
  allowed_profiles: string[];
  max_tasks: number;
  max_parallel: number;
  max_depth: number;
  max_correction_rounds: number;
  required_outcomes: string[];
}

export interface SessionPolicyDefinition {
  resume: "preferred";
  compact_before_replace: boolean;
}

export interface ManagedArtifactEnvelope {
  schema_version: "1.0";
  issue_number: number;
  stage: string;
  stage_session_id: string;
  observed_at: string;
}

export interface DelegatedTaskDefinition {
  task_id: string;
  title: string;
  objective: string;
  profile: string;
  required: boolean;
  depends_on: string[];
  read_scope: string[];
  write_scope: string[];
  timeout_seconds: number;
  expected_result: "task_result";
}

export interface RootCorrectionAction {
  task_id: string;
  target_run_id: string;
  mode: "resume" | "replace";
  reason: string;
  required_corrections: string[];
  evidence_refs: string[];
}

export interface RootAssessmentRequirement {
  id: string;
  status: "pass" | "fail" | "blocked" | "not_run";
  evidence_refs: string[];
}

export interface RootPassAssessment {
  assessment_id: string;
  requirements: RootAssessmentRequirement[];
  task_results_reviewed: string[];
  unresolved_defects: string[];
  risk_summary: string;
  recommendation: "advance" | "retry" | "return" | "block" | "fail";
}

export interface RootPassStageArtifact {
  artifact_kind: string;
  status: string;
  summary: string;
  evidence_refs: string[];
  failure_owner?: string;
}

export interface DelegateRootDecision extends ManagedArtifactEnvelope {
  artifact_kind: "root_decision";
  decision_id: string;
  decision_round: number;
  kind: "delegate";
  tasks: DelegatedTaskDefinition[];
}

export interface CorrectRootDecision extends ManagedArtifactEnvelope {
  artifact_kind: "root_decision";
  decision_id: string;
  decision_round: number;
  kind: "correct";
  assessment_id: string;
  actions: RootCorrectionAction[];
}

export interface PassRootDecision extends ManagedArtifactEnvelope {
  artifact_kind: "root_decision";
  decision_id: string;
  decision_round: number;
  kind: "pass";
  assessment: RootPassAssessment;
  stage_artifact: RootPassStageArtifact;
}

export interface BlockedRootDecision extends ManagedArtifactEnvelope {
  artifact_kind: "root_decision";
  decision_id: string;
  decision_round: number;
  kind: "blocked";
  reason: string;
  retryable: boolean;
  evidence_refs: string[];
  recommended_operator_action: string;
}

export type RootDecision =
  | DelegateRootDecision
  | CorrectRootDecision
  | PassRootDecision
  | BlockedRootDecision;

export interface TaskResultCommand {
  command: string;
  status: "passed" | "failed" | "skipped";
  evidence_ref?: string;
}

export interface TaskResult extends ManagedArtifactEnvelope {
  artifact_kind: "task_result";
  task_id: string;
  run_id: string;
  profile: string;
  status: "succeeded" | "blocked" | "failed_retryable" | "failed_terminal";
  summary: string;
  changed_files?: string[];
  commands_run?: TaskResultCommand[];
  evidence_refs: string[];
}

export type ManagedTaskStatus =
  | "planned" | "ready" | "queued" | "running" | "result_received"
  | "accepted" | "rejected" | "blocked" | "failed" | "cancelled" | "lost";

export type ManagedAgentRunStatus =
  | "queued" | "running" | "cancelling" | "succeeded"
  | "blocked" | "failed" | "cancelled" | "lost";

export type ManagedStageSessionStatus =
  | "planned" | "running_root_turn" | "waiting_children" | "assessing"
  | "cancelling" | "suspended" | "completed" | "blocked" | "failed" | "lost";

export interface ManagedRunTelemetry {
  duration_ms?: number;
  error_count?: number;
  token_usage?: { input?: number; output?: number; cache_read?: number; cache_write?: number; total?: number };
  cost?: { estimated_usd?: number; known?: boolean };
}

export interface ManagedCapabilitySnapshot {
  host: "pi";
  capabilities: ManagedHostCapabilityName[];
  observed_at: string;
}

export interface ManagedTask {
  task_id: string;
  stage_session_id: string;
  stage: string;
  title: string;
  objective: string;
  profile: string;
  profile_digest: string;
  required: boolean;
  depends_on: string[];
  read_scope: string[];
  write_scope: string[];
  workspace_mode: WorkspaceMode;
  workspace_path?: string;
  expected_result: "task_result";
  max_attempts: number;
  max_correction_rounds: number;
  timeout_seconds: number;
  status: ManagedTaskStatus;
  ready_event_fingerprint?: string;
  cancellation_fingerprint?: string;
  accepted_result_artifact_id?: string;
}

export interface ManagedAgentRun {
  run_id: string;
  idempotency_key: string;
  stage_session_id: string;
  task_id: string;
  profile: string;
  workflow_digest: string;
  profile_digest: string;
  parent_run_id: string;
  session_id: string;
  session_file: string;
  status: ManagedAgentRunStatus;
  attempt: number;
  correction_round: number;
  started_at?: string;
  last_observed_at?: string;
  ended_at?: string;
  result_artifact_id?: string;
  superseded_result_artifact_ids?: string[];
  result_fingerprint?: string;
  observation_fingerprint?: string;
  cancellation_fingerprint?: string;
  terminal_reason?: string;
  capability_report?: ManagedCapabilitySnapshot;
  telemetry?: ManagedRunTelemetry;
}

export interface ManagedStageSession {
  stage_session_id: string;
  stage: string;
  role_name: string;
  root_session_id: string;
  root_session_file: string;
  workflow_id: string;
  workflow_version: string;
  workflow_digest: string;
  root_role_digest: string;
  status: ManagedStageSessionStatus;
  generation: number;
  creation_fingerprint?: string;
  decision_id?: string;
  decision_fingerprint?: string;
  decision_round: number;
  correction_round: number;
  correction_fingerprint?: string;
  last_mutation_fingerprint?: string;
  verification_round?: number;
  task_ids: string[];
  last_assessment_id?: string;
  resume_requested?: boolean;
  replaced_session_id?: string;
  replacement_reason?: string;
  root_session_status?: "resumable" | "missing" | "corrupt" | "unknown";
  barrier_blockers?: string[];
}
