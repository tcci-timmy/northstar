const secretPatterns = [
  /authorization:\s*bearer/i,
  /gho_[A-Za-z0-9_]+/,
  /github_token/i,
  /api[_-]?key/i,
  /secret/i,
];

export type WatchLogFormat = "json" | "pretty";
export type WatchColorMode = "auto" | "always" | "never";

export interface WatchIssueSummary {
  issueNumber: number;
  status?: string;
  lifecycleState: string;
  stage?: string;
  startedAt?: string;
  stageStartedAt?: string;
  age?: string;
  stageAge?: string;
  hasException?: boolean;
  worker?: string;
  pr?: number;
  lastEvent: string;
  next: string;
}

export interface WatchSummaryTableInput {
  now: string;
  repo?: string;
  cycle: {
    activeIssues?: number;
    effectsStarted?: number;
    historyRows?: number;
  };
  issues: WatchIssueSummary[];
  color?: boolean;
}

export function compactWatchLogLine(payload: Record<string, unknown>): string {
  return JSON.stringify(payload);
}

export function containsSecretLeak(value: string): boolean {
  return secretPatterns.some((pattern) => pattern.test(value));
}

export function createWatchLogFormatter(input: {
  format: WatchLogFormat;
  color: WatchColorMode;
  summaryIntervalSeconds: number;
  now?: () => string;
  repo?: string;
  isColorTerminal?: boolean;
}): { format(event: Record<string, unknown>): string[] } {
  const issues = new Map<number, WatchIssueSummary>();
  const now = input.now ?? (() => new Date().toISOString());
  const color = input.color === "always" || (input.color === "auto" && input.isColorTerminal === true);
  let lastSummaryAtMs: number | undefined;

  return {
    format(event: Record<string, unknown>): string[] {
      if (input.format === "json") return [compactWatchLogLine(event)];
      if (isNoisyEvent(event)) return [];

      const at = now();
      const issue = updateIssueSummary(issues, event);
      if (stringField(event.event) === "watch_cycle") {
        const activeIssues = numberField(event.active_issues);
        const effectsStarted = numberField(event.effects_started);
        const historyRows = numberField(event.history_rows);
        const lines = [
          `${timeLabel(at)}  [CYCLE] active=${activeIssues ?? 0} started=${effectsStarted ?? 0} history=${historyRows ?? 0}`,
        ];
        const atMs = Date.parse(at);
        const shouldPrintSummary = lastSummaryAtMs === undefined ||
          input.summaryIntervalSeconds === 0 ||
          atMs - lastSummaryAtMs >= input.summaryIntervalSeconds * 1000;
        if (shouldPrintSummary) {
          lastSummaryAtMs = atMs;
        const eventIssues = issueSummariesFromEvent(event);
        lines.push(...formatWatchSummaryTable({
            now: at,
            repo: input.repo,
            cycle: { activeIssues, effectsStarted, historyRows },
            issues: (eventIssues ?? [...issues.values()]).sort((a, b) => a.issueNumber - b.issueNumber),
            color,
          }));
        }
        return lines;
      }
      if (!issue) return [`${timeLabel(at)}  ${humanizeEvent(event)}`];
      return [`${timeLabel(at)}  #${issue.issueNumber} ${colorizeState(issue.lifecycleState, color).padEnd(color ? issue.lifecycleState.length : 0)}  ${humanizeEvent(event)}`];
    },
  };
}

export function formatWatchSummaryTable(input: WatchSummaryTableInput): string[] {
  const header = [
    `Northstar Watch  ${timeLabel(input.now)}`,
    input.repo ? `repo=${input.repo}` : undefined,
    `active=${input.cycle.activeIssues ?? 0}`,
    `started=${input.cycle.effectsStarted ?? 0}`,
    `history=${input.cycle.historyRows ?? 0}`,
    ...managementCounters(input.issues),
  ].filter((item): item is string => typeof item === "string").join("  ");
  const rows = [
    header,
    `${pad("Issue", 6)}${pad("Status", 14)}${pad("Stage", 16)}${pad("Started", 11)}${pad("Age", 8)}${pad("Stage Age", 11)}${pad("Err", 6)}${pad("PR", 7)}${pad("Last Event", 28)}Next`,
  ];
  for (const issue of input.issues) {
    const status = issue.status ?? issue.lifecycleState;
    rows.push([
      pad(`#${issue.issueNumber}`, 6),
      pad(colorizeState(status, input.color === true), 14 + ansiExtraWidth(status, input.color === true)),
      pad(issue.stage ?? stageForLifecycle(issue.lifecycleState), 16),
      pad(startedLabel(issue.startedAt), 11),
      pad(issue.age ?? durationLabel(issue.startedAt, input.now), 8),
      pad(issue.stageAge ?? durationLabel(issue.stageStartedAt ?? issue.startedAt, input.now), 11),
      pad(issue.hasException ? "yes" : "-", 6),
      pad(issue.pr ? `#${issue.pr}` : "-", 7),
      pad(shorten(issue.lastEvent, 26), 28),
      issue.next,
    ].join(""));
  }
  return rows;
}

function updateIssueSummary(issues: Map<number, WatchIssueSummary>, event: Record<string, unknown>): WatchIssueSummary | undefined {
  const issueNumber = numberField(event.issue_number) ?? issueNumberFromId(stringField(event.issue_id));
  if (!issueNumber) return undefined;
  const lifecycleState = stringField(event.lifecycle_state) ?? issues.get(issueNumber)?.lifecycleState ?? "unknown";
  const lastEvent = humanizeEvent(event);
  const existing = issues.get(issueNumber);
  const stage = stringField(event.stage) ?? existing?.stage ?? stageForLifecycle(lifecycleState);
  const eventAt = new Date().toISOString();
  const issue = {
    issueNumber,
    status: lifecycleState,
    lifecycleState,
    stage,
    startedAt: existing?.startedAt ?? eventAt,
    stageStartedAt: existing?.stage === stage ? existing?.stageStartedAt ?? eventAt : eventAt,
    hasException: lifecycleState === "exception" || existing?.hasException === true,
    worker: stringField(event.role) ?? existing?.worker ?? "-",
    pr: numberField(event.pr_number) ?? prNumberFromText(stringField(event.message)) ?? existing?.pr,
    lastEvent,
    next: nextActionForLifecycle(lifecycleState),
  };
  issues.set(issueNumber, issue);
  return issue;
}

function issueSummariesFromEvent(event: Record<string, unknown>): WatchIssueSummary[] | undefined {
  const value = event.issues;
  if (!Array.isArray(value)) return undefined;
  const issues: WatchIssueSummary[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    const issueNumber = numberField(record.issueNumber) ?? numberField(record.issue_number);
    const lifecycleState = stringField(record.lifecycleState) ?? stringField(record.lifecycle_state) ?? stringField(record.status);
    if (!issueNumber || !lifecycleState) continue;
    issues.push({
      issueNumber,
      status: stringField(record.status) ?? lifecycleState,
      lifecycleState,
      stage: stringField(record.stage),
      startedAt: stringField(record.startedAt) ?? stringField(record.started_at),
      stageStartedAt: stringField(record.stageStartedAt) ?? stringField(record.stage_started_at),
      age: stringField(record.age),
      stageAge: stringField(record.stageAge) ?? stringField(record.stage_age),
      hasException: record.hasException === true || record.has_exception === true,
      worker: stringField(record.worker),
      pr: numberField(record.pr),
      lastEvent: stringField(record.lastEvent) ?? stringField(record.last_event) ?? lifecycleState,
      next: stringField(record.next) ?? nextActionForLifecycle(lifecycleState),
    });
  }
  return issues;
}

function managementCounters(issues: WatchIssueSummary[]): string[] {
  const counts = new Map<string, number>();
  for (const issue of issues) {
    const status = issue.status ?? issue.lifecycleState;
    counts.set(status, (counts.get(status) ?? 0) + 1);
  }
  return ["ready", "running", "verifying", "releasing", "exception", "completed"]
    .map((status) => `${status}=${counts.get(status) ?? 0}`);
}

function humanizeEvent(event: Record<string, unknown>): string {
  const type = stringField(event.event) ?? "event";
  const target = stringField(event.projection_target);
  const status = stringField(event.status);
  const message = stringField(event.message);
  if (type === "project_synced") return ["project synced", target, status].filter(Boolean).join(" ");
  if (type === "project_sync_failed") return ["project sync failed", target, status].filter(Boolean).join(" ");
  if (type === "runtime_invariant_repair") return ["runtime repair", status].filter(Boolean).join(" ");
  if (type === "completed") return message ?? "completed";
  if (type === "watch_skipped") return `watch skipped ${stringField(event.reason) ?? ""}`.trim();
  if (type === "watch_stopped") return `watch stopped cycles=${numberField(event.cycles) ?? 0}`;
  if (type === "watch_cycle_started") return `watch cycle ${numberField(event.cycle) ?? "?"} started`;
  if (type === "watch_cycle_running") return [
    `watch cycle ${numberField(event.cycle) ?? "?"} running`,
    durationFromMs(numberField(event.elapsed_ms)),
  ].filter(Boolean).join(" ");
  return [type.replaceAll("_", " "), status].filter(Boolean).join(" ");
}

function isNoisyEvent(event: Record<string, unknown>): boolean {
  const type = stringField(event.event) ?? "";
  return type.includes("heartbeat");
}

function nextActionForLifecycle(lifecycle: string): string {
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

function stageForLifecycle(lifecycle: string): string {
  if (lifecycle === "running") return "implementation";
  if (lifecycle === "verifying" || lifecycle === "verified") return "verification";
  if (lifecycle === "release_pending" || lifecycle === "releasing") return "release";
  return "-";
}

function colorizeState(state: string, enabled: boolean): string {
  if (!enabled) return state;
  const code = state === "completed" ? 32
    : state === "exception" || state === "failed" || state === "quarantined" ? 31
      : state === "release_pending" || state === "releasing" ? 33
        : state === "verifying" || state === "verified" ? 35
          : state === "running" ? 34
            : state === "ready" ? 36
              : 90;
  return `\u001b[${code}m${state}\u001b[0m`;
}

function ansiExtraWidth(text: string, enabled: boolean): number {
  return enabled ? colorizeState(text, true).length - text.length : 0;
}

function pad(value: string, width: number): string {
  return value.length >= width ? `${value} ` : value.padEnd(width);
}

function shorten(value: string, width: number): string {
  return value.length <= width ? value : `${value.slice(0, Math.max(0, width - 3))}...`;
}

function startedLabel(value: string | undefined): string {
  return value ? timeLabel(value) : "-";
}

function durationLabel(from: string | undefined, to: string): string {
  if (!from) return "-";
  const deltaMs = Date.parse(to) - Date.parse(from);
  if (!Number.isFinite(deltaMs) || deltaMs < 0) return "-";
  const seconds = Math.floor(deltaMs / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  if (hours < 24) return remainingMinutes > 0 ? `${hours}h${remainingMinutes}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  const remainingHours = hours % 24;
  return remainingHours > 0 ? `${days}d${remainingHours}h` : `${days}d`;
}

function durationFromMs(value: number | undefined): string | undefined {
  if (value === undefined || !Number.isFinite(value) || value < 0) return undefined;
  const seconds = Math.floor(value / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m${seconds % 60}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h${minutes % 60}m`;
}

function timeLabel(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value.slice(11, 19) || value;
  return date.toISOString().slice(11, 19);
}

function stringField(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function numberField(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function issueNumberFromId(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const match = /(?:^|:)(\d+)$/.exec(value);
  return match ? Number(match[1]) : undefined;
}

function prNumberFromText(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const match = /\bPR\s+#(\d+)/i.exec(value);
  return match ? Number(match[1]) : undefined;
}
