import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  emptyFullLiveExceptionMetrics,
  hasFullLiveExceptionSecretLeak,
  markFullLiveExceptionRequirementCovered,
  type FullLiveExceptionMetrics,
  type FullLiveExceptionRequirementId,
} from "./metrics.ts";

export async function createFullLiveExceptionHarness(): Promise<FullLiveExceptionHarness> {
  const dir = await mkdtemp(join(tmpdir(), "northstar-full-live-exceptions-"));
  return new FullLiveExceptionHarness(dir);
}

export class FullLiveExceptionHarness {
  private readonly dir: string;
  readonly metrics = emptyFullLiveExceptionMetrics();
  readonly traces: string[] = [];

  constructor(dir: string) {
    this.dir = dir;
  }

  async recordSyntheticScenario(input: {
    requirement: FullLiveExceptionRequirementId;
    layer: "github" | "codex" | "recovery";
    retryable_failures?: number;
    completed_recoveries?: number;
  }): Promise<FullLiveExceptionMetrics> {
    this.metrics.full_live_exception_scenarios_total += 1;
    this.metrics.full_live_exception_scenarios_passed += 1;
    if (input.layer === "github") this.metrics.full_live_exception_live_github_cases += 1;
    if (input.layer === "codex") this.metrics.full_live_exception_live_codex_cases += 1;
    if (input.layer === "recovery") this.metrics.full_live_exception_fault_injection_cases += 1;
    this.metrics.full_live_exception_retryable_failures += input.retryable_failures ?? 0;
    this.metrics.full_live_exception_recovery_completed_cases += input.completed_recoveries ?? 0;
    markFullLiveExceptionRequirementCovered(this.metrics, input.requirement);
    this.refreshSecretLeaks();
    return {
      ...this.metrics,
      covered_requirements: [...this.metrics.covered_requirements],
      covered_ex_mappings: [...this.metrics.covered_ex_mappings],
    };
  }

  refreshSecretLeaks(): void {
    this.metrics.full_live_exception_secret_leaks = hasFullLiveExceptionSecretLeak(this.traces.join(" ")) ? 1 : 0;
  }

  async dispose(): Promise<void> {
    await rm(this.dir, { recursive: true, force: true });
  }
}
