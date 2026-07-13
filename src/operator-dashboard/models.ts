import type { HostAdapterName } from "../config/schema.ts";
import type { HistoryEntry, IssueSnapshot, LifecycleState } from "../types/control-plane.ts";

export const northstarHostAdapters = ["codex", "opencode", "pi"] as const satisfies readonly HostAdapterName[];
export const northstarWizardPhases = ["plan", "setup", "execute", "monitor", "recovery", "report"] as const;
export type NorthstarWizardPhase = typeof northstarWizardPhases[number];

export type OperatorActionName = "intake" | "start" | "reconcile" | "release" | "repair-runtime" | "retry-sync" | "resume" | "quarantine" | "inspect";
export interface NorthstarOperatorActionDescriptor {
  action: OperatorActionName;
  label: string;
  requiresConfirmation: boolean;
  style: "primary" | "secondary" | "danger";
}
export type WizardActionName =
  | "select_phase"
  | "generate_command_plan"
  | "approve_gate"
  | "reject_gate"
  | "run_phase_action";

export interface NorthstarProjectCapabilities {
  hostAdapters: readonly HostAdapterName[];
  optionalParameters: readonly ("skill" | "model")[];
  mcpServers: {
    status: "design_only";
    configurable: false;
    supported: false;
  };
}

export const defaultNorthstarProjectCapabilities: NorthstarProjectCapabilities = {
  hostAdapters: northstarHostAdapters,
  optionalParameters: ["skill", "model"],
  mcpServers: {
    status: "design_only",
    configurable: false,
    supported: false,
  },
};

export interface NorthstarProjectSummary {
  projectId: string;
  name: string;
  root: string;
  repo: string;
  hostAdapter: HostAdapterName;
  configPath: string;
  runtimeDbPath: string;
  capabilities: NorthstarProjectCapabilities;
  telemetry?: NorthstarProjectTelemetry;
}

export interface NorthstarBoard {
  project: NorthstarProjectSummary;
  groups: NorthstarBoardGroup[];
}

export interface NorthstarBoardGroup {
  lifecycle: LifecycleState;
  cards: NorthstarBoardCard[];
}

export interface NorthstarBoardCard {
  issueId: string;
  issueNumber: string | null;
  title: string;
  lifecycle: LifecycleState;
  currentStage: string | null;
  latestHostAdapter: HostAdapterName | null;
  dependencyCount: number;
  blocked: boolean;
  prUrl: string | null;
  mergeSha: string | null;
  latestRootSessionId: string | null;
  latestChildRunId: string | null;
  activeStreamAdapter: HostAdapterName | null;
  activeStreamSessionId: string | null;
  activeStreamChildRunId: string | null;
  lastHeartbeatAt: string | null;
  nextRecommendedAction: string;
  projectionFailure: boolean;
  telemetry: NorthstarIssueTelemetry;
}

export interface NorthstarTokenUsageSummary {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
}

export interface NorthstarCostSummary {
  estimatedUsd: number;
  known: boolean;
}

export interface NorthstarIssueTelemetry {
  durationMs: number;
  errorCount: number;
  tokenUsage: NorthstarTokenUsageSummary;
  cost: NorthstarCostSummary;
  sessionCount: number;
  knownTokenSessionCount: number;
  knownCostSessionCount: number;
}

export type NorthstarManagedRootSessionStatus = "resumable" | "missing" | "corrupt" | "unknown";

export interface NorthstarManagedOwnerLease {
  lease_id: string;
  root_session_id: string;
  role: string;
  generation: number;
  heartbeat_seq: number;
  last_heartbeat_at: string | null;
  expires_at: string | null;
}

export interface NorthstarManagedLifecycleReadModel {
  lifecycle_state: LifecycleState;
  current_stage: string | null;
  current_session_id: string | null;
  owner_lease: NorthstarManagedOwnerLease | null;
}

export interface NorthstarManagedStageSessionReadModel {
  stage_session_id: string;
  stage: string;
  role_name: string;
  status: string;
  root_session_id: string;
  root_session_file: string | null;
  root_generation: number;
  root_session_status: NorthstarManagedRootSessionStatus;
  resumable: boolean;
  decision_round: number;
  correction_round: number;
  verification_round: number | null;
  task_ids: string[];
  barrier_blockers: string[];
  resume_requested: boolean;
  replaced_session_id: string | null;
  replacement_reason: string | null;
  root_assessment_status: string | null;
}

export type NorthstarManagedTaskAcceptanceStatus = "pending" | "received" | "accepted" | "rejected" | "blocked" | "not_applicable";

export interface NorthstarManagedTaskReadModel {
  task_id: string;
  stage_session_id: string;
  stage: string;
  title: string;
  profile: string;
  required: boolean;
  depends_on: string[];
  read_scope: string[];
  write_scope: string[];
  workspace_mode: string;
  status: string;
  acceptance_status: NorthstarManagedTaskAcceptanceStatus;
  current_run_id: string | null;
  accepted_result_artifact_id: string | null;
  max_attempts: number;
  max_correction_rounds: number;
}

export type NorthstarManagedHostSessionStatus = NorthstarManagedRootSessionStatus;

export interface NorthstarManagedHostSessionReadModel {
  kind: "root" | "child";
  host: HostAdapterName | null;
  session_id: string;
  session_file: string | null;
  stage_session_id: string;
  root_session_id: string;
  run_id: string | null;
  task_id: string | null;
  host_session_status: NorthstarManagedRootSessionStatus;
  resumable: boolean;
  generation: number | null;
  replaced_session_id: string | null;
  replacement_reason: string | null;
}

export interface NorthstarManagedTokenUsage {
  input: number;
  output: number;
  cache_read: number;
  cache_write: number;
  total: number;
}

export interface NorthstarManagedCost {
  estimated_usd: number;
  known: boolean;
}

export interface NorthstarManagedExecutionReadModel {
  run_id: string;
  task_id: string;
  stage_session_id: string;
  profile: string;
  execution_status: string;
  attempt: number;
  correction_round: number;
  started_at: string | null;
  last_observed_at: string | null;
  ended_at: string | null;
  terminal_reason: string | null;
  result_artifact_id: string | null;
  superseded_result_artifact_ids: string[];
  capability_report: {
    host: "pi";
    capabilities: string[];
    observed_at: string | null;
  } | null;
  telemetry: {
    duration_ms: number;
    error_count: number;
    token_usage: NorthstarManagedTokenUsage;
    cost: NorthstarManagedCost;
  };
}

export interface NorthstarManagedBarrierReadModel {
  stage_session_id: string;
  status: "clear" | "blocked";
  blockers: string[];
  active_run_ids: string[];
  pending_task_ids: string[];
  assessment_status: string | null;
}

export interface NorthstarManagedProjectionReadModel {
  target: string;
  status: string;
  attempt: number | null;
  next_retry_at: string | null;
  last_error: string | null;
}

export interface NorthstarManagedFeedbackReadModel {
  failure_owner: string | null;
  feedback: string | null;
  evidence_refs: string[];
  verification_stage_session_id: string | null;
  verification_round: number | null;
}

export interface NorthstarProjectTelemetry extends NorthstarIssueTelemetry {
  completion: {
    completed: number;
    total: number;
    percent: number;
  };
  activeCount: number;
  attentionCount: number;
}

export interface NorthstarIssueDetail {
  snapshot: IssueSnapshot;
  title: string;
  sourceUrl: string | null;
  labels: string[];
  inspect: Record<string, unknown>;
  timeline: NorthstarRunEvent[];
  sessionLinks: NorthstarSessionLink[];
  acceptedArtifacts: NorthstarArtifactSummary[];
  availableActions: NorthstarOperatorActionDescriptor[];
}

export interface NorthstarRunEvent {
  id: string;
  sequence: number;
  eventType: string;
  severity: "info" | "warning" | "error";
  createdAt: string | null;
  summary: string;
  payloadPreview: unknown;
}

export interface NorthstarSessionLink {
  host: HostAdapterName;
  rootSessionId: string;
  childRunId: string;
  sessionId: string;
  streamAdapter: HostAdapterName | null;
  streamSessionId: string | null;
  href: string | null;
}

export interface NorthstarArtifactSummary {
  historyId: number;
  artifactHistoryId: number;
  artifact_history_id: unknown;
  kind: string;
  summary: string;
}

export interface NorthstarWizardState {
  projectId: string;
  currentPhase: NorthstarWizardPhase;
  phases: NorthstarWizardPhaseState[];
  selectedOptions: Record<string, unknown>;
  commandPlans: NorthstarCommandPlan[];
  confirmationGates: NorthstarConfirmationGate[];
  evidence: NorthstarWizardEvidence[];
  nextRecommendedAction: string | null;
}

export interface NorthstarWizardPhaseState {
  phase: NorthstarWizardPhase;
  status: "not_started" | "ready" | "waiting_for_confirmation" | "running" | "completed" | "blocked";
  summary: string;
  requiredInputs: string[];
  completedChecks: string[];
  blockers: string[];
}

export interface NorthstarCommandPlan {
  id: string;
  phase: NorthstarWizardPhase;
  description: string;
  argv: string[];
  expectedEffects: string[];
  risk: "low" | "medium" | "high";
  requiresConfirmation: boolean;
}

export interface NorthstarConfirmationGate {
  id: string;
  phase: NorthstarWizardPhase;
  title: string;
  reason: string;
  commandPlanIds: string[];
  status: "open" | "approved" | "rejected";
}

export interface NorthstarWizardEvidence {
  phase: NorthstarWizardPhase;
  kind: "doctor" | "config" | "github" | "project" | "runtime" | "verification" | "recovery" | "report";
  summary: string;
  links: Array<{ label: string; url: string }>;
  payloadPreview: unknown;
}

export type ResumeTargetLifecycle = "ready" | "running";

export interface OperatorActionRequest {
  action: OperatorActionName;
  issueId: string;
  confirmed?: boolean;
  reason?: string;
  targetLifecycle?: ResumeTargetLifecycle;
}

export interface OperatorActionResponse {
  action: OperatorActionName;
  result: unknown;
  updatedIssue?: NorthstarIssueDetail;
  nextRecommendedAction: string | null;
}

export interface WizardActionRequest {
  action: WizardActionName;
  phase?: NorthstarWizardPhase;
  gateId?: string;
  commandPlanId?: string;
  issueId?: string;
  options?: Record<string, unknown>;
  confirmed?: boolean;
}

export interface WizardActionResponse {
  state: NorthstarWizardState;
  actionResult?: unknown;
}

export interface DashboardReadInput {
  project: NorthstarProjectSummary;
  issues: IssueSnapshot[];
  historiesByIssueId: Map<string, HistoryEntry[]>;
  now: string;
}
