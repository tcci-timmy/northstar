import type { IssuePacket } from "./types.ts";

export interface GitHubIssueIntakeAdapterOptions {
  repo: string;
  token: string;
  fetch?: typeof fetch;
  baseBranch?: string;
}

export class GitHubIssueIntakeAdapter {
  private readonly options: GitHubIssueIntakeAdapterOptions;
  private readonly fetchImpl: typeof fetch;
  private readonly baseBranch: string;

  constructor(options: GitHubIssueIntakeAdapterOptions) {
    this.options = options;
    this.fetchImpl = options.fetch ?? fetch;
    this.baseBranch = options.baseBranch ?? "main";
  }

  async listIssuePackets(): Promise<IssuePacket[]> {
    const response = await this.fetchImpl(`https://api.github.com/repos/${this.options.repo}/issues?state=open`, {
      headers: {
        "accept": "application/vnd.github+json",
        "authorization": `Bearer ${this.options.token}`,
        "x-github-api-version": "2022-11-28",
      },
    });
    if (!response.ok) {
      throw new Error(`GitHub issue intake failed with ${response.status}: ${await response.text()}`);
    }
    const issues = await response.json() as Array<{
      number: number;
      title: string;
      html_url: string;
      body?: string | null;
      labels?: Array<{ name?: string }>;
    }>;
    return issues.map((issue) => ({
      issue_number: String(issue.number),
      title: issue.title,
      source: "github",
      source_url: issue.html_url,
      branch: `northstar/issue-${issue.number}`,
      base_branch: this.baseBranch,
      labels: (issue.labels ?? []).map((label) => String(label.name ?? "")).filter(Boolean),
      dependencies: [],
      raw_text: issue.body ?? "",
      ready_for_agent: true,
    }));
  }
}
