import type { HistoryEntry, IssueSnapshot, LifecycleState } from "../types/control-plane.ts";
import type {
  ExceptionPolicyActionDefinition,
  ExceptionPolicyRuleDefinition,
  WorkflowDefinition,
} from "../types/workflow.ts";

export interface ResolveExceptionOptions {
  maxRecoveryAttempts: number;
  now: string;
}

export interface ResolveExceptionResult {
  snapshot: IssueSnapshot;
  history: HistoryEntry[];
}

export interface ResolveManagedVerificationReturnOptions extends ResolveExceptionOptions {
  failureOwner: string;
}

export function resolveManagedVerificationReturn(
  snapshot: IssueSnapshot,
  options: ResolveManagedVerificationReturnOptions,
): ResolveExceptionResult {
  const next = structuredClone(snapshot) as IssueSnapshot;
  const sessions = next.runtime_context_json.stage_sessions;
  const implementation = sessions?.implementation;
  const verification = sessions?.verification;
  if (
    options.failureOwner !== "implementation" ||
    !implementation ||
    !verification ||
    numberValue(exceptionRecord(next).attempt_count) >= options.maxRecoveryAttempts
  ) {
    return { snapshot: next, history: [] };
  }

  const payload = objectValue(exceptionRecord(next).payload);
  const feedback = compactStrings(
    Array.isArray(payload.feedback_for_implementation)
      ? payload.feedback_for_implementation
      : synthesizeImplementationFeedback(exceptionRecord(next), payload),
    32,
    2_000,
  );
  const evidenceRefs = compactStrings(payload.evidence_refs, 32, 1_000);

  implementation.status = "suspended";
  implementation.resume_requested = true;
  implementation.root_session_status = "unknown";
  verification.status = "suspended";
  verification.resume_requested = false;
  verification.root_session_status = "unknown";
  next.lifecycle_state = "ready";
  next.runtime_context_json.stage_cursor = "implementation";
  next.runtime_context_json.managed_correction_feedback = {
    failure_owner: "implementation",
    feedback,
    evidence_refs: evidenceRefs,
    verification_stage_session_id: verification.stage_session_id,
    verification_round: verification.verification_round ?? 1,
  };
  delete next.current_session_id;
  delete next.runtime_context_json.owner_lease;

  return {
    snapshot: next,
    history: [{
      event_type: "managed_verification_returned",
      payload: {
        failure_owner: "implementation",
        implementation_stage_session_id: implementation.stage_session_id,
        verification_stage_session_id: verification.stage_session_id,
        implementation_root_session_id: implementation.root_session_id,
        verification_root_session_id: verification.root_session_id,
        evidence_refs: evidenceRefs,
      },
      created_at: options.now,
    }],
  };
}

export function resolveExceptionPolicy(
  snapshot: IssueSnapshot,
  workflow: WorkflowDefinition,
  options: ResolveExceptionOptions,
): ResolveExceptionResult {
  const next = structuredClone(snapshot) as IssueSnapshot;
  if (next.lifecycle_state !== "exception") {
    return { snapshot: next, history: [] };
  }

  const exception = exceptionRecord(next);
  const rule = firstMatchingRule(workflow.exception_policy?.rules ?? [], exception);
  const baseAction = rule?.action ?? workflow.exception_policy?.default.action ?? { type: "quarantine" as const };
  const attemptCount = numberValue(exception.attempt_count);
  const exhausted = attemptCount >= options.maxRecoveryAttempts;
  const action = exhausted && rule?.on_exhausted
    ? exhaustedAction(rule.on_exhausted.type)
    : baseAction;

  const actionHistory = applyAction(next, workflow, action, exception, options);
  next.runtime_context_json.exception = {
    ...next.runtime_context_json.exception,
    state: "resolved",
    last_reconciled_at: options.now,
    resolved_action: action.type,
    exhausted,
  };

  return {
    snapshot: next,
    history: [
      ...actionHistory,
      {
        event_type: "exception_resolved",
        payload: {
          exception_id: stringValue(exception.id, "unknown-exception"),
          rule: rule?.name ?? "default",
          action: action.type,
          exhausted,
          source_stage: exception.source_stage,
          target_stage: action.target_stage,
        },
      },
    ],
  };
}

function firstMatchingRule(
  rules: ExceptionPolicyRuleDefinition[],
  exception: Record<string, unknown>,
): ExceptionPolicyRuleDefinition | undefined {
  return rules.find((rule) =>
    Object.entries(rule.match).every(([field, expected]) => exceptionMatchFieldValue(exception, field) === expected));
}

function exceptionMatchFieldValue(exception: Record<string, unknown>, field: string): unknown {
  if (field === "failure_owner") {
    return objectValue(exception.payload).failure_owner;
  }
  return exception[field];
}

function applyAction(
  snapshot: IssueSnapshot,
  workflow: WorkflowDefinition,
  action: ExceptionPolicyActionDefinition,
  exception: Record<string, unknown>,
  options: ResolveExceptionOptions,
): HistoryEntry[] {
  if (
    action.type === "return_to_stage" &&
    action.target_stage === "implementation" &&
    action.session === "resume" &&
    exception.source_stage === "verification" &&
    objectValue(exception.payload).failure_owner === "implementation"
  ) {
    const managed = resolveManagedVerificationReturn(snapshot, {
      ...options,
      failureOwner: "implementation",
    });
    Object.assign(snapshot, managed.snapshot);
    return managed.history;
  }

  delete snapshot.current_session_id;
  delete snapshot.runtime_context_json.owner_lease;

  if (action.type === "quarantine") {
    snapshot.lifecycle_state = "quarantined";
    return [];
  }

  if (action.type === "fail") {
    snapshot.lifecycle_state = "failed";
    return [];
  }

  const targetStage = action.type === "retry_same_stage"
    ? stringValue(exception.source_stage, "")
    : action.target_stage ?? "";
  const stage = workflow.stages[targetStage];
  if (!stage) {
    snapshot.lifecycle_state = "quarantined";
    return [];
  }

  snapshot.runtime_context_json.stage_cursor = targetStage;
  if (
    isRuntimeInvariantRetry(action, exception) ||
    restartsFirstStage(action, workflow, targetStage) ||
    routesThroughWorkerDispatch(workflow, targetStage)
  ) {
    snapshot.lifecycle_state = "ready";
    snapshot.runtime_context_json.child_runs = [];
  } else {
    snapshot.lifecycle_state = stage.lifecycle_state as LifecycleState;
  }

  if (action.type === "return_to_stage" && action.carry_forward) {
    const payload = objectValue(exception.payload);
    const carry: Record<string, unknown> = {};
    for (const field of action.carry_forward) {
      if (payload[field] !== undefined) {
        carry[field] = payload[field];
      } else if (field === "feedback_for_implementation") {
        const synthesized = synthesizeImplementationFeedback(exception, payload);
        if (synthesized.length > 0) carry[field] = synthesized;
      }
    }
    snapshot.runtime_context_json.exception_carry_forward = carry;
  }
  return [];
}

function isRuntimeInvariantRetry(
  action: ExceptionPolicyActionDefinition,
  exception: Record<string, unknown>,
): boolean {
  return action.type === "retry_same_stage" && exception.category === "runtime_invariant";
}

function routesThroughWorkerDispatch(workflow: WorkflowDefinition, targetStage: string): boolean {
  const lifecycle = workflow.stages[targetStage]?.lifecycle_state;
  return lifecycle === "releasing" || lifecycle === "release_pending";
}

function restartsFirstStage(
  action: ExceptionPolicyActionDefinition,
  workflow: WorkflowDefinition,
  targetStage: string,
): boolean {
  return (action.type === "retry_stage" || action.type === "return_to_stage") && targetStage === Object.keys(workflow.stages)[0];
}

function exhaustedAction(type: "quarantine" | "fail"): ExceptionPolicyActionDefinition {
  return {
    type: type === "quarantine" ? "quarantine" : "fail",
  };
}

function exceptionRecord(snapshot: IssueSnapshot): Record<string, unknown> {
  const value = snapshot.runtime_context_json.exception;
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function objectValue(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function numberValue(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : 0;
}

function stringValue(value: unknown, fallback: string): string {
  return typeof value === "string" && value.length > 0
    ? value
    : fallback;
}

function synthesizeImplementationFeedback(
  exception: Record<string, unknown>,
  payload: Record<string, unknown>,
): string[] {
  const feedback: string[] = [];
  const summary = sanitizedString(payload.summary) || sanitizedString(exception.summary);
  if (summary) feedback.push(summary);

  for (const finding of reviewFindings(payload.review)) {
    const text = findingSummary(finding);
    if (text) feedback.push(text);
  }

  return feedback;
}

function reviewFindings(value: unknown): Record<string, unknown>[] {
  const review = objectValue(value);
  const findings = review.findings;
  return Array.isArray(findings)
    ? findings.filter((finding): finding is Record<string, unknown> =>
      typeof finding === "object" && finding !== null && !Array.isArray(finding))
    : [];
}

function findingSummary(finding: Record<string, unknown>): string {
  const summary = sanitizedString(finding.summary) || sanitizedString(finding.message);
  if (!summary) return "";
  const severity = sanitizedString(finding.severity);
  const area = sanitizedString(finding.area) || sanitizedString(finding.category);
  const prefix = [
    severity ? `[${severity}]` : "",
    area ? `${area}:` : "",
  ].filter(Boolean).join(" ");
  return prefix ? `${prefix} ${summary}` : summary;
}

function sanitizedString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function compactStrings(value: unknown, limit: number, maxLength: number): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => item.slice(0, maxLength)))]
    .slice(0, limit);
}
