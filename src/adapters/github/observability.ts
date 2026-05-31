import { redactSecrets } from "../../runtime/redaction.ts";
import { projectionFailureEvent } from "./projector.ts";
import { GitHubProjectV2Client } from "./project-v2.ts";

export interface GitHubObservabilityAdapterOptions {
  repo: string;
  token: string;
  fetch?: typeof fetch;
  now?: () => string;
  retryDelaySeconds?: number;
}

export class GitHubObservabilityAdapter {
  private readonly repo: string;
  private readonly token: string;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => string;
  private readonly retryDelaySeconds: number;
  private readonly projectClients = new Map<string, GitHubProjectV2Client>();

  constructor(options: GitHubObservabilityAdapterOptions) {
    this.repo = options.repo;
    this.token = options.token;
    this.fetchImpl = options.fetch ?? fetch;
    this.now = options.now ?? (() => new Date().toISOString());
    this.retryDelaySeconds = options.retryDelaySeconds ?? 60;
  }

  async syncIssueProgress(input: {
    issueNumber: number;
    lifecycleState: string;
    comment: string;
    statusMarkdown: string;
  }): Promise<void> {
    const label = stateLabel[input.lifecycleState] ?? `northstar:${input.lifecycleState}`;
    await this.request(`/issues/${input.issueNumber}/labels`, "POST", { labels: [label] });
    await this.request(`/issues/${input.issueNumber}/comments`, "POST", { body: input.comment });

    const issue = await this.request<{ body?: string | null }>(`/issues/${input.issueNumber}`, "GET");
    await this.request(`/issues/${input.issueNumber}`, "PATCH", {
      body: replaceStatusMarker(issue.body ?? "", input.statusMarkdown),
    });
  }

  async trySyncIssueProgress(input: {
    issueNumber: number;
    lifecycleState: string;
    comment: string;
    statusMarkdown: string;
  }) {
    try {
      await this.syncIssueProgress(input);
      return {
        type: "projection_result",
        projection_target: "github_observability",
        status: "success",
        mutates_lifecycle: false,
        payload: input,
      };
    } catch (error) {
      return {
        ...projectionFailureEvent(
          "github_observability",
          redactShortTokens(error instanceof Error ? error.message : String(error)),
          addSeconds(this.now(), this.retryDelaySeconds),
          { payload: input },
        ),
        mutates_lifecycle: false,
      };
    }
  }

  async syncPrProgress(input: { prNumber: number; body: string }): Promise<void> {
    await this.request(`/issues/${input.prNumber}/comments`, "POST", { body: input.body });
  }

  async syncProjectFields(input: {
    issueNumber: number;
    lifecycleState: string;
    projectId?: string;
    fields?: Record<string, unknown>;
  }) {
    if (!input.projectId) {
      return {
        type: "projection_skipped",
        projection_target: "github_project",
        status: "skipped",
        reason: "github.project.project_id is not configured",
        mutates_lifecycle: false,
        payload: redactedProjectionPayload(input),
      };
    }
    try {
      const metrics = await this.projectClient(input.projectId).syncIssueFields({
        issueNumber: input.issueNumber,
        lifecycle: input.lifecycleState,
        fields: input.fields,
      });
      return {
        type: "projection_result",
        projection_target: "github_project",
        status: "success",
        mutates_lifecycle: false,
        payload: redactedProjectionPayload(input, metrics),
      };
    } catch (error) {
      return {
        ...projectionFailureEvent(
          "github_project",
          redactShortTokens(error instanceof Error ? error.message : String(error)),
          addSeconds(this.now(), this.retryDelaySeconds),
          { payload: redactedProjectionPayload(input) },
        ),
        mutates_lifecycle: false,
      };
    }
  }

  private async request<T = unknown>(path: string, method: string, body?: unknown): Promise<T> {
    const response = await this.fetchImpl(`https://api.github.com/repos/${this.repo}${path}`, {
      method,
      headers: this.githubHeaders(),
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok) {
      throw new Error(`GitHub observability failed with ${response.status}: ${redactShortTokens(await response.text())}`);
    }
    return await response.json() as T;
  }

  private githubHeaders() {
    return {
      "accept": "application/vnd.github+json",
      "authorization": `Bearer ${this.token}`,
      "content-type": "application/json",
      "x-github-api-version": "2022-11-28",
    };
  }

  private projectClient(projectId: string): GitHubProjectV2Client {
    const existing = this.projectClients.get(projectId);
    if (existing) {
      return existing;
    }
    const client = new GitHubProjectV2Client({
      repo: this.repo,
      projectId,
      token: this.token,
      fetch: this.fetchImpl,
    });
    this.projectClients.set(projectId, client);
    return client;
  }
}

export const stateLabel: Record<string, string> = {
  ready: "northstar:ready",
  claimed: "northstar:claimed",
  running: "northstar:running",
  verifying: "northstar:verifying",
  verified: "northstar:verified",
  release_pending: "northstar:release-pending",
  completed: "northstar:completed",
  quarantined: "northstar:quarantined",
  failed: "northstar:failed",
};

export function replaceStatusMarker(body: string, markdown: string): string {
  const marker = `<!-- northstar-status -->\n${markdown}\n<!-- /northstar-status -->`;
  const pattern = /<!-- northstar-status -->[\s\S]*?<!-- \/northstar-status -->/;
  return pattern.test(body) ? body.replace(pattern, marker) : `${marker}\n\n${body}`;
}

function addSeconds(value: string, seconds: number): string {
  return new Date(Date.parse(value) + seconds * 1000).toISOString();
}

function redactShortTokens(value: string): string {
  return redactSecrets(value).replace(/\b(?:ghp|gho|github_pat)_[A-Za-z0-9_]+\b/g, "[REDACTED]");
}

function redactedProjectionPayload(
  input: {
    issueNumber: number;
    lifecycleState: string;
    projectId?: string;
    fields?: Record<string, unknown>;
  },
  metrics?: Record<string, number>,
): Record<string, unknown> {
  return redactSecrets({
    ...input,
    ...(metrics === undefined ? {} : { metrics }),
  });
}
