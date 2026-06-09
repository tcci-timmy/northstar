import type { LifecycleState } from "../types/control-plane.ts";

export const activeLifecycleStates = ["claimed", "running", "verifying", "releasing"] as const;
export const terminalLifecycleStates = ["completed", "cancelled", "failed", "quarantined"] as const;

export type ActiveLifecycleState = (typeof activeLifecycleStates)[number];
export type TerminalLifecycleState = (typeof terminalLifecycleStates)[number];

const activeLifecycleStateSet = new Set<string>(activeLifecycleStates);
const terminalLifecycleStateSet = new Set<string>(terminalLifecycleStates);

export function isActiveLifecycleState(value: unknown): value is ActiveLifecycleState {
  return typeof value === "string" && activeLifecycleStateSet.has(value);
}

export function isTerminalLifecycleState(value: unknown): value is TerminalLifecycleState {
  return typeof value === "string" && terminalLifecycleStateSet.has(value);
}

export function defaultStageForLifecycle(lifecycle: string): string | undefined {
  if (lifecycle === "running") return "implementation";
  if (lifecycle === "verifying" || lifecycle === "verified") return "verification";
  if (lifecycle === "release_pending" || lifecycle === "releasing") return "release";
  return undefined;
}

export function defaultNextActionForLifecycle(lifecycle: LifecycleState | string): string {
  if (lifecycle === "ready") return "queued";
  if (lifecycle === "running") return "wait artifact";
  if (lifecycle === "verifying") return "wait verifier";
  if (lifecycle === "verified") return "wait release";
  if (lifecycle === "release_pending") return "await approval";
  if (lifecycle === "releasing") return "wait release";
  if (lifecycle === "exception") return "reconcile";
  if (lifecycle === "quarantined") return "operator";
  if (lifecycle === "completed") return "done";
  if (lifecycle === "failed" || lifecycle === "cancelled") return "terminal";
  return "inspect";
}
