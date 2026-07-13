import type { ProductionHostName } from "./capabilities.ts";
import type {
  AgentProfileDefinition,
  ManagedHostCapabilityName,
  ManagedRunTelemetry,
  ManagedTask,
  RootDecision,
  TaskResult,
} from "../../types/managed-agent.ts";

export interface ManagedAgentHostAdapter {
  capabilities(): readonly ManagedHostCapabilityName[];
  prepareRoot?(input: CreateManagedRootInput): Promise<ManagedHostSessionHandle>;
  activateRoot?(input: ActivateManagedRootInput): Promise<ManagedHostSessionHandle>;
  createRoot(input: CreateManagedRootInput): Promise<ManagedHostSessionHandle>;
  runRootTurn(input: RunManagedRootTurnInput): Promise<ManagedRootDecisionObservation>;
  forkChildren(input: ForkManagedChildrenInput): Promise<ManagedHostChildHandle[]>;
  runChildTurn(input: RunManagedChildTurnInput): Promise<ManagedTaskResultObservation>;
  resumeSession(input: ResumeManagedSessionInput): Promise<ManagedHostTurnObservation>;
  compactSession?(input: CompactManagedSessionInput): Promise<ManagedHostSessionHandle>;
  inspectTree(input: InspectManagedTreeInput): Promise<ManagedHostTreeObservation>;
  abortTree(input: AbortManagedTreeInput): Promise<ManagedHostTreeObservation>;
}

export interface ActivateManagedRootInput {
  root: ManagedHostSessionHandle;
  idempotencyKey: string;
}

export interface CreateManagedRootInput {
  issueId: string;
  issueNumber: number;
  stage: string;
  stageSessionId: string;
  roleName: string;
  model: string;
  tools: string[];
  loadSkills: string[];
  workingDirectory: string;
  prompt: string;
  idempotencyKey: string;
}

export interface RunManagedRootTurnInput {
  root: ManagedHostSessionHandle;
  prompt: string;
  expectedDecisionRound: number;
  idempotencyKey: string;
}

export interface ForkManagedChildrenInput {
  root: ManagedHostSessionHandle;
  tasks: ManagedTask[];
  profiles: Record<string, AgentProfileDefinition>;
  maxParallel: number;
  idempotencyKey: string;
  replacementRunIds?: Record<string, string>;
}

export interface RunManagedChildTurnInput {
  child: ManagedHostChildHandle;
  prompt: string;
  idempotencyKey: string;
}

export interface ResumeManagedSessionInput {
  session: ManagedHostSessionHandle | ManagedHostChildHandle;
  prompt: string;
  expectedArtifactKind: "root_decision" | "task_result";
  idempotencyKey: string;
}

export interface CompactManagedSessionInput {
  session: ManagedHostSessionHandle | ManagedHostChildHandle;
  summary: string;
  idempotencyKey: string;
}

export interface InspectManagedTreeInput {
  root: ManagedHostSessionHandle;
  issueId: string;
  stageSessionId: string;
  idempotencyKey: string;
}

export interface AbortManagedTreeInput {
  root: ManagedHostSessionHandle;
  issueId: string;
  stageSessionId: string;
  reason: string;
  idempotencyKey: string;
}

export interface ManagedHostSessionHandle {
  host: ProductionHostName;
  sessionId: string;
  sessionFile: string;
  sessionStatus: "resumable" | "missing" | "corrupt" | "unknown";
  executionStatus: "idle" | "queued" | "running" | "cancelling" | "terminated" | "unknown";
}

export interface ManagedHostChildHandle extends ManagedHostSessionHandle {
  runId: string;
  taskId: string;
  parentSessionId: string;
}

export interface ManagedRootDecisionObservation {
  sessionId: string;
  decision: RootDecision;
  startedAt: string;
  endedAt: string;
  telemetry: ManagedRunTelemetry;
}

export interface ManagedTaskResultObservation {
  sessionId: string;
  runId: string;
  result: TaskResult;
  startedAt: string;
  endedAt: string;
  telemetry: ManagedRunTelemetry;
}

export type ManagedHostTurnObservation = ManagedRootDecisionObservation | ManagedTaskResultObservation;

export interface ManagedHostTreeObservation {
  root: ManagedHostSessionHandle;
  children: ManagedHostChildHandle[];
  observedAt: string;
}
