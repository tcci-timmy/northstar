import type { SqliteControlPlaneStore } from "../runtime/store.ts";
import type { IssueSnapshot, StateMachineResult } from "../types/control-plane.ts";

export interface IssueTransitionCommitInput {
  store: SqliteControlPlaneStore;
  issueId: string;
  transition: Pick<StateMachineResult, "snapshot" | "history" | "operatorMessages">;
  requireNoOperatorMessages?: boolean;
}

export function commitIssueTransition(input: IssueTransitionCommitInput): IssueSnapshot {
  if (input.requireNoOperatorMessages) {
    assertNoOperatorMessages(input.transition, input.issueId);
  }
  input.store.appendHistoryBatchAndUpdateSnapshot(
    input.issueId,
    input.transition.history,
    input.transition.snapshot,
  );
  return input.transition.snapshot;
}

export function assertNoOperatorMessages(
  transition: Pick<StateMachineResult, "operatorMessages">,
  issueId: string,
): void {
  if (transition.operatorMessages.length === 0) return;
  const reason = transition.operatorMessages
    .map((message) => `${message.code}: ${message.message}`)
    .join("; ");
  throw new Error(`Issue ${issueId} transition blocked by operator guard: ${reason}`);
}
