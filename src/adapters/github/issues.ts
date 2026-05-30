import { redactSecrets } from "../../runtime/redaction.ts";

export interface GitHubReadyIssue {
  issueId: string;
  number: number;
  title: string;
  body: string;
  sourceUrl: string;
  labels: string[];
  dependencies: number[];
}

interface GitHubApiIssue {
  number: number;
  title: string;
  body?: string | null;
  html_url: string;
  labels: Array<{ name: string }>;
  pull_request?: unknown;
}

export class GitHubIssueIntakeAdapter {
  private readonly repo: string;
  private readonly token: string;
  private readonly readyLabel: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: {
    repo: string;
    token: string;
    readyLabel: string;
    fetch?: typeof fetch;
  }) {
    this.repo = options.repo;
    this.token = options.token;
    this.readyLabel = options.readyLabel;
    this.fetchImpl = options.fetch ?? fetch;
  }

  async listReadyIssues(): Promise<GitHubReadyIssue[]> {
    const issues = await this.request<GitHubApiIssue[]>("/issues?state=open&per_page=100");
    return issues
      .filter((item) => item.pull_request === undefined)
      .filter((item) => item.labels.some((label) => label.name === this.readyLabel))
      .map((item) => this.normalize(item))
      .sort((a, b) => a.number - b.number);
  }

  async readIssue(number: number): Promise<GitHubReadyIssue> {
    return this.normalize(await this.request<GitHubApiIssue>(`/issues/${number}`));
  }

  private normalize(item: GitHubApiIssue): GitHubReadyIssue {
    const body = item.body ?? "";
    return {
      issueId: `github:${item.number}`,
      number: item.number,
      title: item.title,
      body,
      sourceUrl: item.html_url,
      labels: item.labels.map((label) => label.name),
      dependencies: parseIssueDependencies(body),
    };
  }

  private async request<T>(path: string): Promise<T> {
    const response = await this.fetchImpl(`https://api.github.com/repos/${this.repo}${path}`, {
      method: "GET",
      headers: {
        "accept": "application/vnd.github+json",
        "authorization": `Bearer ${this.token}`,
        "x-github-api-version": "2022-11-28",
      },
    });
    if (!response.ok) {
      throw new Error(`GitHub issue intake failed with ${response.status}: ${redactSecrets(await response.text())}`);
    }
    return await response.json() as T;
  }
}

export function parseIssueDependencies(body: string): number[] {
  const result = new Set<number>();
  const dependencyPattern = /(?:Depends-On|Blocked-By):\s+(?:[\w.-]+\/[\w.-]+)?#(\d+)/gi;
  for (const match of body.matchAll(dependencyPattern)) {
    result.add(Number(match[1]));
  }
  return [...result].sort((a, b) => a - b);
}
