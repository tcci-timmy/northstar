import type { HistoryEntry, IssueSnapshot } from "../types/control-plane.ts";
import { activeLifecycleStates, inspectInvariantViolations } from "./state-machine.ts";

export function repairSnapshot(snapshot: IssueSnapshot, now: string): { snapshot: IssueSnapshot; history: HistoryEntry[] } {
  const next = structuredClone(snapshot) as IssueSnapshot;
  const history: HistoryEntry[] = [];

  backfillChildRootSessionBindings(next, history);

  if (hasConfirmedMerge(next)) {
    if (next.lifecycle_state !== "completed") {
      next.lifecycle_state = "completed";
      history.push(adminAction("restore_completed_after_confirmed_merge"));
    }
  }

  const violations = inspectInvariantViolations(next, now);
  if (violations.length > 0 && activeLifecycleStates.includes(next.lifecycle_state)) {
    next.lifecycle_state = "quarantined";
    history.push(adminAction("quarantine_active_issue_without_valid_lease", { violations }));
  }

  if ((next.lifecycle_state === "completed" || next.lifecycle_state === "failed") && (
    next.current_session_id !== undefined || next.runtime_context_json.stage_cursor !== undefined
  )) {
    delete next.current_session_id;
    delete next.runtime_context_json.stage_cursor;
    history.push(adminAction("clear_terminal_stale_session_projection"));
  }

  if (next.lifecycle_state === "ready" && next.current_session_id !== undefined) {
    delete next.current_session_id;
    history.push(adminAction("clear_ready_stale_session_fence"));
  }

  return { snapshot: next, history };
}

function backfillChildRootSessionBindings(snapshot: IssueSnapshot, history: HistoryEntry[]): void {
  const lease = snapshot.runtime_context_json.owner_lease;
  const childRuns = snapshot.runtime_context_json.child_runs ?? [];
  if (!lease || childRuns.length === 0) {
    return;
  }

  let changed = false;
  for (const childRun of childRuns) {
    if (childRun.lease_id === lease.lease_id && !childRun.root_session_id) {
      childRun.root_session_id = lease.root_session_id;
      changed = true;
    }
  }

  if (changed) {
    history.push(adminAction("backfill_child_root_session_binding", {
      lease_id: lease.lease_id,
      root_session_id: lease.root_session_id,
    }));
  }
}

function hasConfirmedMerge(snapshot: IssueSnapshot): boolean {
  const release = snapshot.runtime_context_json.release;
  return typeof release === "object" && release !== null && (release as Record<string, unknown>).pr_merged === true;
}

function adminAction(action: string, extra: Record<string, unknown> = {}): HistoryEntry {
  return {
    event_type: "admin_action",
    payload: { action, ...extra },
  };
}
