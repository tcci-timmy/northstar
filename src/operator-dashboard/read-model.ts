import { inspectIssueSnapshot } from "../orchestrator/inspect.ts";
import { isActiveLifecycleState } from "../runtime/lifecycle-policy.ts";
import { redactSecrets } from "../runtime/redaction.ts";
import { lifecycleStates, type HistoryEntry, type IssueSnapshot, type LifecycleState } from "../types/control-plane.ts";
import type { HostAdapterName } from "../config/schema.ts";
import type {
  DashboardReadInput,
  NorthstarArtifactSummary,
  NorthstarBoard,
  NorthstarBoardCard,
  NorthstarIssueTelemetry,
  NorthstarIssueDetail,
  NorthstarOperatorActionDescriptor,
  NorthstarProjectSummary,
  NorthstarProjectTelemetry,
  NorthstarRunEvent,
  NorthstarSessionLink,
  NorthstarTokenUsageSummary,
} from "./models.ts";

export interface NorthstarIssueDetailReadInput {
  project: NorthstarProjectSummary;
  snapshot: IssueSnapshot;
  history: HistoryEntry[];
  now: string;
}

const hostAdapters = new Set<HostAdapterName>(["codex", "opencode", "pi"]);
const maxAcceptedArtifacts = 20;
const maxDashboardTimeline = 100;

export function buildNorthstarBoard(input: DashboardReadInput): NorthstarBoard {
  const groups = lifecycleStates.map((lifecycle) => ({
    lifecycle,
    cards: input.issues
      .filter((snapshot) => snapshot.lifecycle_state === lifecycle)
      .map((snapshot) => issueCardForSnapshot(snapshot, input.historiesByIssueId.get(snapshot.issue_id) ?? [])),
  }));
  const cards = groups.flatMap((group) => group.cards);

  return {
    project: {
      ...input.project,
      telemetry: projectTelemetryForCards(cards),
    },
    groups,
  };
}

export function buildNorthstarIssueDetail(input: NorthstarIssueDetailReadInput): NorthstarIssueDetail {
  const packet = issuePacket(input.snapshot);
  return {
    snapshot: sanitizeDashboardValue(redactSecrets(input.snapshot)) as IssueSnapshot,
    title: stringValue(packet.title) ?? input.snapshot.issue_id,
    sourceUrl: stringValue(packet.source_url ?? packet.sourceUrl),
    labels: stringArray(packet.labels),
    inspect: redactSecrets(inspectIssueSnapshot(input.snapshot, input.history)) as unknown as Record<string, unknown>,
    timeline: input.history.slice(-maxDashboardTimeline).map(runEventForHistory),
    sessionLinks: sessionLinksForSnapshot(input.snapshot),
    acceptedArtifacts: acceptedArtifactsForHistory(input.history),
    availableActions: availableActionsForSnapshot(input.snapshot, input.history),
  };
}

export function runEventForHistory(entry: HistoryEntry): NorthstarRunEvent {
  return {
    id: String(entry.id ?? entry.sequence ?? entry.event_type),
    sequence: entry.sequence ?? 0,
    eventType: entry.event_type,
    severity: eventSeverity(entry.event_type),
    createdAt: entry.created_at ?? null,
    summary: eventSummary(entry),
    payloadPreview: compactPayloadPreview(maskSecretPrefixes(entry.payload)),
  };
}

function issueCardForSnapshot(snapshot: IssueSnapshot, history: HistoryEntry[]): NorthstarBoardCard {
  const packet = issuePacket(snapshot);
  const inspect = inspectIssueSnapshot(snapshot, history);
  const latestRun = [...(snapshot.runtime_context_json.child_runs ?? [])].at(-1);
  const activeStream = activeStreamRun(snapshot);
  return {
    issueId: snapshot.issue_id,
    issueNumber: stringValue(packet.issue_number ?? packet.issueNumber),
    title: stringValue(packet.title) ?? snapshot.issue_id,
    lifecycle: snapshot.lifecycle_state,
    currentStage: stringValue(snapshot.runtime_context_json.stage_cursor ?? snapshot.runtime_context_json.current_stage),
    latestHostAdapter: latestHostAdapter(snapshot),
    dependencyCount: arrayValue(packet.dependencies).length,
    blocked: isBlocked(snapshot),
    prUrl: inspect.pr_url,
    mergeSha: inspect.merge_sha,
    latestRootSessionId: latestRun?.root_session_id ?? null,
    latestChildRunId: latestRun?.child_run_id ?? null,
    activeStreamAdapter: activeStream?.adapter ?? null,
    activeStreamSessionId: activeStream?.sessionId ?? null,
    activeStreamChildRunId: activeStream?.childRunId ?? null,
    lastHeartbeatAt: latestRun?.last_seen_at ?? inspect.last_heartbeat,
    nextRecommendedAction: nextRecommendedAction(snapshot.lifecycle_state, history, snapshot.runtime_context_json.projection_sync ?? []),
    projectionFailure: projectionFailure(snapshot),
    telemetry: issueTelemetryForSnapshot(snapshot, history),
  };
}

function issueTelemetryForSnapshot(snapshot: IssueSnapshot, history: HistoryEntry[]): NorthstarIssueTelemetry {
  const runs = snapshot.runtime_context_json.child_runs ?? [];
  const tokenUsage = zeroTokenUsage();
  let durationMs = 0;
  let sessionErrorCount = 0;
  let estimatedUsd = 0;
  let knownTokenSessionCount = 0;
  let knownCostSessionCount = 0;

  for (const run of runs) {
    durationMs += childRunDurationMs(run);
    sessionErrorCount += nonNegativeNumber(objectValue(run.telemetry)?.errorCount) ?? 0;

    const telemetry = objectValue(run.telemetry);
    const usage = objectValue(telemetry?.tokenUsage);
    if (usage) {
      knownTokenSessionCount += 1;
      addTokenUsage(tokenUsage, usage);
    }

    const cost = objectValue(telemetry?.cost);
    const costValue = nonNegativeNumber(cost?.estimatedUsd);
    if (costValue !== undefined) {
      knownCostSessionCount += 1;
      estimatedUsd += costValue;
    }
  }

  const historyErrorCount = history.filter((entry) => eventSeverity(entry.event_type) === "error").length;
  return {
    durationMs,
    errorCount: sessionErrorCount + historyErrorCount,
    tokenUsage,
    cost: {
      estimatedUsd,
      known: knownCostSessionCount > 0,
    },
    sessionCount: runs.length,
    knownTokenSessionCount,
    knownCostSessionCount,
  };
}

function projectTelemetryForCards(cards: NorthstarBoardCard[]): NorthstarProjectTelemetry {
  const tokenUsage = zeroTokenUsage();
  let durationMs = 0;
  let errorCount = 0;
  let estimatedUsd = 0;
  let sessionCount = 0;
  let knownTokenSessionCount = 0;
  let knownCostSessionCount = 0;

  for (const card of cards) {
    durationMs += card.telemetry.durationMs;
    errorCount += card.telemetry.errorCount;
    addTokenUsage(tokenUsage, card.telemetry.tokenUsage);
    estimatedUsd += card.telemetry.cost.estimatedUsd;
    sessionCount += card.telemetry.sessionCount;
    knownTokenSessionCount += card.telemetry.knownTokenSessionCount;
    knownCostSessionCount += card.telemetry.knownCostSessionCount;
  }

  const total = cards.length;
  const completed = cards.filter((card) => card.lifecycle === "completed").length;
  return {
    durationMs,
    errorCount,
    tokenUsage,
    cost: {
      estimatedUsd,
      known: knownCostSessionCount > 0,
    },
    sessionCount,
    knownTokenSessionCount,
    knownCostSessionCount,
    completion: {
      completed,
      total,
      percent: total === 0 ? 0 : Math.round((completed / total) * 100),
    },
    activeCount: cards.filter((card) => isActiveLifecycleState(card.lifecycle)).length,
    attentionCount: cards.filter((card) => attentionCard(card)).length,
  };
}

function attentionCard(card: NorthstarBoardCard): boolean {
  return card.blocked || card.projectionFailure || card.lifecycle === "failed" || card.lifecycle === "quarantined" || card.lifecycle === "exception";
}

function childRunDurationMs(run: NonNullable<IssueSnapshot["runtime_context_json"]["child_runs"]>[number]): number {
  const explicit = nonNegativeNumber(objectValue(run.telemetry)?.durationMs);
  if (explicit !== undefined) return explicit;
  const started = Date.parse(run.started_at);
  const lastSeen = Date.parse(run.last_seen_at);
  if (!Number.isFinite(started) || !Number.isFinite(lastSeen) || lastSeen < started) return 0;
  return lastSeen - started;
}

function zeroTokenUsage(): NorthstarTokenUsageSummary {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
}

function addTokenUsage(total: NorthstarTokenUsageSummary, usage: Record<string, unknown> | NorthstarTokenUsageSummary): void {
  const input = nonNegativeNumber(usage.input) ?? 0;
  const output = nonNegativeNumber(usage.output) ?? 0;
  const cacheRead = nonNegativeNumber(usage.cacheRead) ?? nonNegativeNumber(usage.cache_read) ?? 0;
  const cacheWrite = nonNegativeNumber(usage.cacheWrite) ?? nonNegativeNumber(usage.cache_write) ?? 0;
  total.input += input;
  total.output += output;
  total.cacheRead += cacheRead;
  total.cacheWrite += cacheWrite;
  total.total += nonNegativeNumber(usage.total) ?? input + output + cacheRead + cacheWrite;
}

function nextRecommendedAction(lifecycle: LifecycleState, history: HistoryEntry[], projectionSync: Array<Record<string, unknown>>): string {
  if (lifecycle === "completed" || lifecycle === "cancelled") return "none";
  if (lifecycle === "quarantined") return "resume";
  if (latestRetryableProjectionStatus(projectionSync) || latestRetryableEffectStatus(history)) return "retry-sync";
  if (lifecycle === "ready") return "start";
  if (lifecycle === "claimed" || lifecycle === "running" || lifecycle === "verifying" || lifecycle === "releasing") return "reconcile";
  if (lifecycle === "release_pending") return "approve-release";
  if (lifecycle === "verified") return "release";
  if (lifecycle === "failed") return "inspect";
  return "inspect";
}

function availableActionsForSnapshot(snapshot: IssueSnapshot, history: HistoryEntry[]): NorthstarOperatorActionDescriptor[] {
  const recommendation = nextRecommendedAction(snapshot.lifecycle_state, history, snapshot.runtime_context_json.projection_sync ?? []);
  const actions: NorthstarOperatorActionDescriptor[] = [];

  if (recommendation === "approve-release") {
    actions.push({
      action: "release",
      label: "Approve Release",
      requiresConfirmation: true,
      style: "primary",
    });
  }

  if (snapshot.lifecycle_state !== "quarantined") {
    actions.push({
      action: "quarantine",
      label: "Pause Issue",
      requiresConfirmation: true,
      style: "danger",
    });
  }

  return actions;
}

function latestRetryableProjectionStatus(projectionSync: Array<Record<string, unknown>>): boolean {
  const latestByTarget = new Map<string, string>();
  for (const row of projectionSync) {
    const status = stringValue(row.status);
    if (!status) continue;
    latestByTarget.set(projectionStatusKey(row), status);
  }
  return [...latestByTarget.values()].some((status) => status === "failed" || status === "retryable");
}

function latestRetryableEffectStatus(history: HistoryEntry[]): boolean {
  const latestByEffect = new Map<string, string>();
  for (const entry of history) {
    if (entry.event_type !== "effect_failed_retryable" && entry.event_type !== "effect_result" && entry.event_type !== "project_projection_synced") {
      continue;
    }
    const status = stringValue(entry.payload.status) ?? (entry.event_type === "effect_failed_retryable" ? "retryable" : null);
    if (!status) continue;
    latestByEffect.set(effectStatusKey(entry.payload), status);
  }
  return [...latestByEffect.values()].some((status) => status === "failed" || status === "retryable");
}

function projectionStatusKey(row: Record<string, unknown>): string {
  return stringValue(row.projection_target ?? row.target ?? row.effect_type) ?? "__global__";
}

function effectStatusKey(payload: Record<string, unknown>): string {
  const idempotencyKey = stringValue(payload.idempotency_key);
  return stringValue(payload.effect_id ?? payload.projection_target ?? payload.effect_type) ??
    idempotencyKey?.split(":").slice(0, 2).join(":") ??
    "__global__";
}

function projectionFailure(snapshot: IssueSnapshot): boolean {
  return latestRetryableProjectionStatus(snapshot.runtime_context_json.projection_sync ?? []);
}

function latestHostAdapter(snapshot: IssueSnapshot): HostAdapterName | null {
  const host = [...(snapshot.runtime_context_json.child_runs ?? [])].at(-1)?.capability_report?.host;
  return host && hostAdapters.has(host) ? host : null;
}

function activeStreamRun(snapshot: IssueSnapshot): { adapter: HostAdapterName; sessionId: string; childRunId: string } | null {
  const runs = snapshot.runtime_context_json.child_runs ?? [];
  const lease = snapshot.runtime_context_json.owner_lease;
  const candidates = lease
    ? [
        ...runs.filter((run) => run.lease_id === lease.lease_id),
        ...runs.filter((run) => run.role === lease.role),
      ]
    : [...runs].reverse();

  for (const run of candidates) {
    const sessionId = stringValue(run.stream_session_id);
    const adapter = streamAdapterForRun(run);
    if (sessionId && adapter) {
      return { adapter, sessionId, childRunId: run.child_run_id };
    }
  }

  return null;
}

function sessionLinksForSnapshot(snapshot: IssueSnapshot): NorthstarSessionLink[] {
  return (snapshot.runtime_context_json.child_runs ?? []).flatMap((run) => {
    const streamAdapter = streamAdapterForRun(run);
    const host = streamAdapter ?? run.capability_report?.host;
    if (!host || !hostAdapters.has(host)) return [];
    const streamSessionId = stringValue(run.stream_session_id);
    return [{
      host,
      rootSessionId: run.root_session_id,
      childRunId: run.child_run_id,
      sessionId: run.session_id,
      streamAdapter,
      streamSessionId,
      href: host === "pi" ? `/?session=${encodeURIComponent(streamSessionId ?? run.session_id)}` : null,
    }];
  });
}

function streamAdapterForRun(run: NonNullable<IssueSnapshot["runtime_context_json"]["child_runs"]>[number]): HostAdapterName | null {
  const adapter = run.stream_adapter ?? run.capability_report?.host;
  return adapter && hostAdapters.has(adapter) ? adapter : null;
}

function acceptedArtifactsForHistory(history: HistoryEntry[]): NorthstarArtifactSummary[] {
  const artifactsByHistoryId = new Map(
    history.map((entry) => [entry.id ?? entry.sequence ?? 0, entry] as const),
  );

  return history.flatMap((entry): NorthstarArtifactSummary[] => {
    if (entry.event_type !== "child_artifact_received") return [];
    const status = stringValue(entry.payload.status);
    if (status !== "succeeded" && status !== "success" && status !== "pass") return [];
    const artifactHistoryId = entry.payload.artifact_history_id;
    const artifactHistoryIdNumber = numberValue(artifactHistoryId);
    const artifactEntry = artifactHistoryIdNumber === null ? undefined : artifactsByHistoryId.get(artifactHistoryIdNumber);
    const kind = artifactKindForReceipt(entry, artifactEntry, artifactHistoryIdNumber);
    const summary = artifactSummaryForReceipt(entry, artifactEntry, artifactHistoryIdNumber);
    const historyId = entry.id ?? entry.sequence ?? 0;
    return [{
      historyId,
      artifactHistoryId: artifactHistoryIdNumber ?? historyId,
      artifact_history_id: artifactHistoryId,
      kind,
      summary,
    }];
  }).slice(-maxAcceptedArtifacts);
}

function artifactKindForReceipt(entry: HistoryEntry, artifactEntry: HistoryEntry | undefined, artifactHistoryId: number | null): string {
  if (artifactEntry) {
    return stringValue(artifactEntry.payload.artifact_kind ?? artifactEntry.payload.kind) ?? "artifact";
  }
  if (artifactHistoryId !== null) return "artifact";
  return stringValue(entry.payload.artifact_kind ?? entry.payload.kind) ?? "artifact";
}

function artifactSummaryForReceipt(entry: HistoryEntry, artifactEntry: HistoryEntry | undefined, artifactHistoryId: number | null): string {
  if (artifactEntry) {
    const compact = compactPayloadPreview(maskSecretPrefixes(artifactEntry.payload));
    return boundedRedactedString(artifactEntry.payload.summary) ?? boundedRedactedString(JSON.stringify(compact)) ?? "artifact";
  }
  if (artifactHistoryId !== null) return `artifact history ${artifactHistoryId}`;
  const compact = compactPayloadPreview(maskSecretPrefixes(entry.payload));
  return boundedRedactedString(entry.payload.summary) ?? boundedRedactedString(JSON.stringify(compact)) ?? "artifact";
}

function eventSeverity(eventType: string): NorthstarRunEvent["severity"] {
  if (/failed|quarantine|violation|rejected|exception/.test(eventType)) return "error";
  if (/retry|blocked|stale/.test(eventType)) return "warning";
  return "info";
}

function eventSummary(entry: HistoryEntry): string {
  const summary = boundedRedactedString(entry.payload.summary ?? entry.payload.last_error);
  return summary ?? entry.event_type.replaceAll("_", " ");
}

const rawContentFields = new Set([
  "raw_transcript",
  "terminal_log",
  "raw_browser_trace",
  "full_log",
  "transcript",
  "raw_session_jsonl",
]);

function compactPayloadPreview(value: unknown): unknown {
  const redacted = redactSecrets(value);
  if (redacted === null || redacted === undefined) return redacted;
  if (typeof redacted === "string") {
    return redacted.length > 500 ? `${redacted.slice(0, 500)}...[truncated]` : redacted;
  }
  if (typeof redacted !== "object") return redacted;
  if (Array.isArray(redacted)) {
    return redacted.slice(0, 10).map((item) => compactPayloadPreview(item));
  }

  return Object.fromEntries(
    Object.entries(redacted as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .slice(0, 20)
      .map(([key, nested]) => [
        key,
        rawContentFields.has(key.toLowerCase())
          ? "[redacted raw content]"
          : forbiddenDashboardKey(key)
            ? "[redacted read-model content]"
            : compactPayloadPreview(nested),
      ]),
  );
}

function sanitizeDashboardValue(value: unknown, depth = 5): unknown {
  if (depth <= 0) return "[bounded]";
  if (value === null || value === undefined || typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "string") return value.length > 500 ? `${value.slice(0, 500)}...[truncated]` : value;
  if (Array.isArray(value)) return value.slice(0, 100).map((item) => sanitizeDashboardValue(item, depth - 1));
  if (typeof value !== "object") return String(value);
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).slice(0, 100).map(([key, nested]) => [
    key,
    forbiddenDashboardKey(key) ? "[REDACTED]" : sanitizeDashboardValue(nested, depth - 1),
  ]));
}

function forbiddenDashboardKey(key: string): boolean {
  if (/evidence[_-]?refs?$/i.test(key)) return false;
  return /prompt|transcript|session[_-]?jsonl|model[_-]?messages|raw[_-]?(?:evidence|log|output|response)|evidence|^messages$/i.test(key);
}

function boundedRedactedString(value: unknown): string | null {
  const redacted = stringValue(maskSecretPrefixes(redactSecrets(value)));
  if (!redacted) return null;
  return redacted.length > 500 ? `${redacted.slice(0, 500)}...[truncated]` : redacted;
}

function maskSecretPrefixes<T>(value: T): T {
  if (typeof value === "string") {
    return value.replace(/\b(ghp|gho|github_pat|sk|xoxb|xoxp)_[A-Za-z0-9_=-]{8,}\b/g, "$1_***") as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => maskSecretPrefixes(item)) as T;
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, nested]) => [key, maskSecretPrefixes(nested)]),
    ) as T;
  }
  return value;
}

function issuePacket(snapshot: IssueSnapshot): Record<string, unknown> {
  const packet = snapshot.runtime_context_json.issue_packet;
  return packet && typeof packet === "object" && !Array.isArray(packet) ? packet as Record<string, unknown> : {};
}

function isBlocked(snapshot: IssueSnapshot): boolean {
  return arrayValue(snapshot.runtime_context_json.blocked_by).length > 0 ||
    (snapshot.runtime_context_json.child_runs ?? []).some((run) => run.status === "blocked");
}

function stringArray(value: unknown): string[] {
  return arrayValue(value).map((item) => String(item));
}

function arrayValue(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function objectValue(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function stringValue(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  return String(value);
}

function numberValue(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function nonNegativeNumber(value: unknown): number | undefined {
  const number = numberValue(value);
  return number !== null && number >= 0 ? number : undefined;
}
