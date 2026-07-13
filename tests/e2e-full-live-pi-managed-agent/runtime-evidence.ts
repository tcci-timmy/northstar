import { access } from "node:fs/promises";
import { loadConfig } from "../../src/config/load-config.ts";
import { SqliteControlPlaneStore } from "../../src/runtime/store.ts";
import type { HistoryEntry, IssueSnapshot } from "../../src/types/control-plane.ts";
import type { ManagedAgentRun, ManagedTask } from "../../src/types/managed-agent.ts";
import { piLoader } from "../../src/adapters/host/sdk-loaders.ts";
import { requirePiSdk } from "../../src/adapters/host/pi-worker.ts";

export interface ManagedInterval {
  id: string;
  startedAt: string;
  endedAt?: string;
}

export interface ManagedIssueEvidence {
  issueId: string;
  lifecycle: IssueSnapshot["lifecycle_state"];
  stage: string | undefined;
  stageSessions: IssueSnapshot["runtime_context_json"]["stage_sessions"];
  requiredTasks: ManagedTask[];
  runs: ManagedAgentRun[];
  childIntervals: ManagedInterval[];
  piSessionFiles: string[];
  rootSessionIds: string[];
  childSessionIds: string[];
  branchNames: string[];
  commitShas: string[];
  rootBeforeScopeCorrection?: string;
  rootAfterScopeCorrection?: string;
  responsibleChildBeforeFailure?: string;
  responsibleChildAfterFailure?: string;
  verificationRootBeforeCorrection?: string;
  verificationRootAfterCorrection?: string;
  writeScopeConflictRejections: number;
  verificationFailures: number;
  correctionRounds: number;
  rootDecisionRejectedEvents: number;
  validRootDecisionArtifacts: number;
  stageTreeCancellationRequested: number;
  stageTreeCancelled: number;
  descendantsRunningAfterCancellation: number;
  descendantsQueuedAfterCancellation: number;
  barrierAdvancedAfterCancellation: boolean;
  childTimeoutEvents: number;
  realChildStarted: boolean;
  realChildCommandObserved: boolean;
  realPiAbortSettled: boolean;
  exceptionPolicyApplied: boolean;
  quarantineReason?: string;
  tokenUsageTotal: number;
  configuredDecisionRetryAttempts?: number;
  realRootModelTurns: number;
  finalTestsPassed: boolean;
  dependencyBlockedTaskDispatchedEarly: boolean;
  barrierAdvancedWithActiveRequiredRun: boolean;
  stageTreeReconciledEvents: number;
  rootResumedEvents: number;
  originalChildResumedEvents: number;
  verificationReturns: number;
  rawArtifactLeaks: number;
  prState?: string;
  mergeSha?: string;
  pullRequestsCreated: string[];
  passAssessment?: Record<string, unknown>;
}

export function readManagedIssueEvidence(input: { dbPath: string; issueId: string; configPath?: string }): ManagedIssueEvidence {
  const store = SqliteControlPlaneStore.open(input.dbPath);
  try {
    const snapshot = store.getIssue(input.issueId);
    const history = store.listHistory(input.issueId);
    const sessions = Object.values(snapshot.runtime_context_json.stage_sessions ?? {});
    const tasks = Object.values(snapshot.runtime_context_json.managed_tasks ?? {});
    const runs = Object.values(snapshot.runtime_context_json.agent_runs ?? {});
    const stageSessionIds = new Set(sessions.map((session) => session.stage_session_id));
    const stageRuns = runs.filter((run) => stageSessionIds.has(run.stage_session_id));
    const rootSessionIds = [...new Set(sessions.map((session) => session.root_session_id))];
    const childSessionIds = [...new Set(stageRuns.map((run) => run.session_id))];
    const currentVerificationRoot = sessions.find((session) => session.stage === "verification")?.root_session_id;
    const implementationSessions = sessions.filter((session) => session.stage === "implementation");
    const verificationSessions = sessions.filter((session) => session.stage === "verification");
    const implementationStageSessionIds = new Set(implementationSessions.map((session) => session.stage_session_id));
    const implementationRuns = stageRuns.filter((run) => implementationStageSessionIds.has(run.stage_session_id));
    const implementationRootBeforeFailure = implementationSessions[0]?.root_session_id;
    const implementationRootAfterFailure = implementationSessions.at(-1)?.root_session_id;
    const verificationRootBeforeCorrection = verificationSessions[0]?.root_session_id;
    const verificationRootAfterCorrection = verificationSessions.at(-1)?.root_session_id ?? currentVerificationRoot;
    const correctionRounds = Math.max(0, ...sessions.map((session) => session.correction_round));
    const managedEvents = history.filter((entry) => isManagedHistory(entry));
    const acceptedPass = latestPassAssessment(snapshot, history);
    const rootDecisionSessionIds = history
      .filter((entry) => entry.event_type === "managed_root_decision" && implementationStageSessionIds.has(String(entry.payload.stage_session_id)))
      .map((entry) => stringValue(entry.payload.root_session_id))
      .filter((value): value is string => value !== undefined);
    const pullRequest = pullRequestMetadata(snapshot, history);
    const configuredDecisionRetryAttempts = input.configPath === undefined
      ? undefined
      : loadConfig(input.configPath).runtime.managedAgents.decisionRetryAttempts;
    return {
      issueId: input.issueId,
      lifecycle: snapshot.lifecycle_state,
      stage: snapshot.runtime_context_json.stage_cursor,
      stageSessions: snapshot.runtime_context_json.stage_sessions,
      requiredTasks: tasks.filter((task) => task.required),
      runs: stageRuns,
      childIntervals: stageRuns
        .filter((run) => run.started_at !== undefined)
        .map((run) => ({ id: run.run_id, startedAt: run.started_at!, endedAt: run.ended_at })),
      piSessionFiles: [...new Set([
        ...sessions.map((session) => session.root_session_file),
        ...stageRuns.map((run) => run.session_file),
      ].filter((file): file is string => file.length > 0))],
      rootSessionIds,
      childSessionIds,
      branchNames: pullRequest.branchNames,
      commitShas: pullRequest.commitShas,
      rootBeforeScopeCorrection: rootDecisionSessionIds[0] ?? implementationRootBeforeFailure,
      rootAfterScopeCorrection: rootDecisionSessionIds.at(-1) ?? implementationRootAfterFailure,
      responsibleChildBeforeFailure: implementationRuns[0]?.session_id,
      responsibleChildAfterFailure: implementationRuns.at(-1)?.session_id,
      verificationRootBeforeCorrection,
      verificationRootAfterCorrection,
      writeScopeConflictRejections: history.filter((entry) => entry.event_type === "root_decision_rejected" && /WRITE_SCOPE_CONFLICT/i.test(JSON.stringify(entry.payload))).length,
      verificationFailures: managedEvents.filter((entry) => entry.event_type === "exception_raised" && entry.payload.source_stage === "verification").length,
      correctionRounds,
      rootDecisionRejectedEvents: history.filter((entry) => entry.event_type === "root_decision_rejected").length,
      validRootDecisionArtifacts: history.filter((entry) => entry.event_type === "managed_root_decision").length,
      stageTreeCancellationRequested: history.filter((entry) => entry.event_type === "managed_stage_cancel_requested").length,
      stageTreeCancelled: history.filter((entry) => entry.event_type === "stage_tree_cancelled").length,
      descendantsRunningAfterCancellation: stageRuns.filter((run) => run.status === "running").length,
      descendantsQueuedAfterCancellation: stageRuns.filter((run) => run.status === "queued").length,
      barrierAdvancedAfterCancellation: history.some((entry) => entry.event_type === "managed_stage_completed" && hasEarlierCancellation(history, entry)),
      childTimeoutEvents: history.filter((entry) => /PI_MANAGED_TURN_TIMEOUT|MANAGED_CHILD_TIMEOUT|timeout/i.test(`${entry.event_type} ${JSON.stringify(entry.payload)}`)).length,
      realChildStarted: stageRuns.some((run) => run.started_at !== undefined),
      realChildCommandObserved: history.some((entry) => entry.event_type === "managed_child_result" && /setTimeout.{0,120}30000/.test(JSON.stringify(entry.payload))),
      realPiAbortSettled: history.some((entry) => entry.event_type === "stage_tree_cancelled"),
      exceptionPolicyApplied: history.some((entry) => entry.event_type === "exception_policy_resolved" || entry.event_type === "exception_raised"),
      quarantineReason: quarantineReason(snapshot, history),
      tokenUsageTotal: stageRuns.reduce((total, run) => total + (run.telemetry?.token_usage?.total ?? 0), 0),
      configuredDecisionRetryAttempts,
      realRootModelTurns: 0,
      finalTestsPassed: history.some((entry) => entry.event_type === "managed_child_result" && passedTestCommand(entry.payload)),
      dependencyBlockedTaskDispatchedEarly: dependencyBlockedTaskDispatchedEarly(tasks, history),
      barrierAdvancedWithActiveRequiredRun: barrierAdvancedWithActiveRequiredRun(history),
      stageTreeReconciledEvents: history.filter((entry) => entry.event_type === "managed_stage_reconciled").length,
      rootResumedEvents: history.filter((entry) => entry.event_type === "managed_stage_root_resumed").length,
      originalChildResumedEvents: history.filter((entry) => entry.event_type === "managed_command_planned" && entry.payload.command_type === "resume_child").length,
      verificationReturns: history.filter((entry) => entry.event_type === "managed_verification_returned").length,
      rawArtifactLeaks: countRawArtifactLeaks(managedEvents),
      mergeSha: pullRequest.mergeSha,
      pullRequestsCreated: pullRequest.numbers,
      passAssessment: acceptedPass,
    };
  } finally {
    store.close();
  }
}

export interface PiSessionFileEvidence {
  path: string;
  sessionId: string;
  modelTurns: number;
}

export async function validatePiSessionFiles(paths: readonly string[]): Promise<PiSessionFileEvidence[]> {
  const unique = [...new Set(paths)];
  const sdk = requirePiSdk(await piLoader());
  const evidence: PiSessionFileEvidence[] = [];
  for (const sessionFile of unique) {
    await access(sessionFile);
    const manager = sdk.SessionManager.open(sessionFile);
    const sessionId = manager.getSessionId();
    if (!sessionId) throw new Error(`Pi session file has no session id: ${sessionFile}`);
    const entries = (manager as unknown as { getEntries?: () => unknown[] }).getEntries?.() ?? [];
    const modelTurns = entries.filter((entry) => {
      const value = objectValue(entry);
      return value?.type === "message" && objectValue(value.message)?.role === "assistant";
    }).length;
    evidence.push({ path: sessionFile, sessionId, modelTurns });
  }
  return evidence;
}

function isManagedHistory(entry: HistoryEntry): boolean {
  return entry.event_type.startsWith("managed_") || entry.event_type === "root_decision_rejected" || entry.event_type === "exception_raised";
}

function latestPassAssessment(snapshot: IssueSnapshot, history: HistoryEntry[]): Record<string, unknown> | undefined {
  const assessments = snapshot.runtime_context_json.managed_stage_assessments;
  if (assessments && typeof assessments === "object" && !Array.isArray(assessments)) {
    const stage = snapshot.runtime_context_json.stage_cursor ?? Object.keys(assessments).at(-1);
    const value = stage ? (assessments as Record<string, unknown>)[stage] : undefined;
    if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  }
  const pass = [...history].reverse().find((entry) => entry.event_type === "managed_root_decision" && entry.payload.decision_kind === "pass");
  return pass?.payload;
}

function pullRequestMetadata(snapshot: IssueSnapshot, history: HistoryEntry[]): {
  numbers: string[];
  branchNames: string[];
  commitShas: string[];
  mergeSha?: string;
} {
  const pr = objectValue(snapshot.runtime_context_json.pr);
  const numbers = new Set<string>();
  const branchNames = new Set<string>();
  const commitShas = new Set<string>();
  const addNumber = (value: unknown) => {
    if (Number.isInteger(value) && Number(value) > 0) numbers.add(String(value));
  };
  addNumber(pr?.prNumber ?? pr?.number);
  if (typeof pr?.branch === "string" && pr.branch.length > 0) branchNames.add(pr.branch);
  if (typeof pr?.commitSha === "string" && pr.commitSha.length > 0) commitShas.add(pr.commitSha);
  for (const entry of history) {
    if (entry.event_type !== "pull_request_recorded" && entry.event_type !== "external_merge_detected") continue;
    addNumber(entry.payload.pr_number);
    if (typeof entry.payload.branch === "string" && entry.payload.branch.length > 0) branchNames.add(entry.payload.branch);
    if (typeof entry.payload.commit_sha === "string" && entry.payload.commit_sha.length > 0) commitShas.add(entry.payload.commit_sha);
    if (typeof entry.payload.head_commit === "string" && entry.payload.head_commit.length > 0) commitShas.add(entry.payload.head_commit);
  }
  const release = objectValue(snapshot.runtime_context_json.release);
  const mergeSha = stringValue(release?.merge_sha ?? release?.merge_commit)
    ?? [...history].reverse().map((entry) => entry.event_type === "release_completed" ? stringValue(entry.payload.merge_sha) : undefined).find((value): value is string => value !== undefined);
  return { numbers: [...numbers], branchNames: [...branchNames], commitShas: [...commitShas], mergeSha };
}

function quarantineReason(snapshot: IssueSnapshot, history: HistoryEntry[]): string | undefined {
  const exception = snapshot.runtime_context_json.exception;
  if (exception && typeof exception === "object" && !Array.isArray(exception)) {
    const summary = (exception as Record<string, unknown>).summary;
    if (typeof summary === "string") return summary;
  }
  return [...history].reverse().find((entry) => entry.event_type === "issue_quarantined")?.payload.reason as string | undefined;
}

function hasEarlierCancellation(history: HistoryEntry[], entry: HistoryEntry): boolean {
  const at = entry.created_at ?? "";
  return history.some((item) => (item.event_type === "managed_stage_cancel_requested" || item.event_type === "stage_tree_cancelled") && (item.created_at ?? "") <= at);
}

function dependencyBlockedTaskDispatchedEarly(tasks: ManagedTask[], history: HistoryEntry[]): boolean {
  const taskById = new Map(tasks.map((task) => [task.task_id, task]));
  return history.some((entry) => {
    if (entry.event_type !== "managed_child_spawned") return false;
    const task = taskById.get(String(entry.payload.task_id));
    if (!task || task.depends_on.length === 0) return false;
    const dispatchedAt = entry.created_at ?? "";
    return history.some((candidate) => candidate.event_type === "managed_task_result_accepted"
      && task.depends_on.includes(String(candidate.payload.task_id))
      && (candidate.created_at ?? "") > dispatchedAt);
  });
}

function barrierAdvancedWithActiveRequiredRun(history: HistoryEntry[]): boolean {
  return history.some((entry, index) => {
    if (entry.event_type !== "managed_stage_completed" || entry.payload.transition !== "advance") return false;
    const priorBarrier = [...history.slice(0, index)].reverse().find((candidate) => candidate.event_type === "managed_stage_barrier");
    const blockers = priorBarrier?.payload.blockers;
    return Array.isArray(blockers) && blockers.some((blocker) => typeof blocker === "string" && blocker.startsWith("active_run:"));
  });
}

function passedTestCommand(payload: Record<string, unknown>): boolean {
  const result = objectValue(payload.result);
  const commands = result?.commands_run;
  return Array.isArray(commands) && commands.some((command) => {
    const value = objectValue(command);
    return value?.status === "passed" && typeof value.command === "string" && /(^|\s)(npm|pnpm|yarn|node)\b.*(test|check)/i.test(value.command);
  });
}

function countRawArtifactLeaks(entries: HistoryEntry[]): number {
  const forbidden = new Set(["prompt", "raw_transcript", "raw_log", "terminal_log", "terminal_output", "stdout", "stderr", "secret", "api_key", "access_token", "authorization"]);
  let count = 0;
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (!value || typeof value !== "object") return;
    for (const [key, child] of Object.entries(value)) {
      if (forbidden.has(key.toLowerCase())) count += 1;
      visit(child);
    }
  };
  for (const entry of entries) visit(entry.payload);
  return count;
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function objectValue(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
