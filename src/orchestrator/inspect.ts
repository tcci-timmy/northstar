import type { HistoryEntry, IssueSnapshot } from "../types/control-plane.ts";

export interface OrchestratorInspectModel {
  issue_id: string;
  lifecycle_state: string;
  dependencies: unknown;
  owner_lease: unknown;
  root_sessions: string[];
  child_runs: unknown[];
  pr: unknown;
  retryable_effects: HistoryEntry[];
  next_action: string;
  fields_present: number;
}

export function inspectIssueSnapshot(snapshot: IssueSnapshot, history: HistoryEntry[]): OrchestratorInspectModel {
  const childRuns = snapshot.runtime_context_json.child_runs ?? [];
  const retryableEffects = history.filter((row) => row.event_type === "effect_failed_retryable");
  return {
    issue_id: snapshot.issue_id,
    lifecycle_state: snapshot.lifecycle_state,
    dependencies: snapshot.runtime_context_json.dependencies ?? [],
    owner_lease: snapshot.runtime_context_json.owner_lease ?? null,
    root_sessions: childRuns.map((run) => run.root_session_id).filter((value, index, values) => values.indexOf(value) === index),
    child_runs: childRuns,
    pr: snapshot.runtime_context_json.pr ?? null,
    retryable_effects: retryableEffects,
    next_action: nextAction(snapshot.lifecycle_state),
    fields_present: 8,
  };
}

function nextAction(state: string): string {
  if (state === "ready") return "start";
  if (state === "running" || state === "verifying") return "reconcile";
  if (state === "verified") return "release";
  if (state === "completed") return "none";
  return "inspect_history";
}
