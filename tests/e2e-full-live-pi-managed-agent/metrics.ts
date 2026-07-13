import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";

export interface ManagedPiLiveMetrics {
  issues_completed: number;
  roots_resumed: number;
  original_children_resumed: number;
  parallel_children_observed: number;
  duplicate_runs: number;
  verification_returns: number;
  restart_recoveries: number;
  cancelled_trees: number;
  active_descendants_after_cancel: number;
  timed_out_children: number;
  invalid_root_decisions_rejected: number;
  failure_cases_quarantined: number;
  raw_artifact_leaks: number;
}

export function emptyManagedPiLiveMetrics(): ManagedPiLiveMetrics {
  return {
    issues_completed: 0,
    roots_resumed: 0,
    original_children_resumed: 0,
    parallel_children_observed: 0,
    duplicate_runs: 0,
    verification_returns: 0,
    restart_recoveries: 0,
    cancelled_trees: 0,
    active_descendants_after_cancel: 0,
    timed_out_children: 0,
    invalid_root_decisions_rejected: 0,
    failure_cases_quarantined: 0,
    raw_artifact_leaks: 0,
  };
}

export function assertManagedPiLiveMetrics(metrics: ManagedPiLiveMetrics): void {
  assert.equal(metrics.issues_completed, 3);
  assert.equal(metrics.roots_resumed >= 2, true);
  assert.equal(metrics.original_children_resumed >= 1, true);
  assert.equal(metrics.parallel_children_observed >= 2, true);
  assert.equal(metrics.duplicate_runs, 0);
  assert.equal(metrics.verification_returns >= 1, true);
  assert.equal(metrics.restart_recoveries, 1);
  assert.equal(metrics.cancelled_trees, 1);
  assert.equal(metrics.active_descendants_after_cancel, 0);
  assert.equal(metrics.timed_out_children >= 1, true);
  assert.equal(metrics.invalid_root_decisions_rejected >= 2, true);
  assert.equal(metrics.failure_cases_quarantined, 3);
  assert.equal(metrics.raw_artifact_leaks, 0);
}

export type ManagedPiLiveCaseMetrics = Partial<ManagedPiLiveMetrics>;

export function recordManagedPiLiveCase(caseName: string, metrics: ManagedPiLiveCaseMetrics, filePath = process.env.NORTHSTAR_LIVE_METRICS_FILE): void {
  if (!filePath) return;
  let current: Record<string, ManagedPiLiveCaseMetrics> = {};
  try {
    current = JSON.parse(readFileSync(filePath, "utf8")) as Record<string, ManagedPiLiveCaseMetrics>;
  } catch {
    current = {};
  }
  current[caseName] = metrics;
  writeFileSync(filePath, `${JSON.stringify(current, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
}

export function mergeManagedPiLiveCaseMetrics(cases: Record<string, ManagedPiLiveCaseMetrics>): ManagedPiLiveMetrics {
  const total = emptyManagedPiLiveMetrics();
  for (const metrics of Object.values(cases)) {
    for (const [key, value] of Object.entries(metrics) as Array<[keyof ManagedPiLiveMetrics, number | undefined]>) {
      if (value === undefined) continue;
      if (key === "duplicate_runs" || key === "raw_artifact_leaks") total[key] = Math.max(total[key], value);
      else total[key] += value;
    }
  }
  return total;
}
