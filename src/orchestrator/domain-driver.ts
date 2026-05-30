export interface StagePreparation {
  worktreePath: string;
  branch: string;
}

export interface PullRequestResult {
  prNumber: number;
  prUrl: string;
  branch: string;
  commitSha: string;
}

export interface ReleaseResult {
  confirmed: boolean;
  mergeSha: string;
}

export interface DomainDriver {
  prepareStage(input: { issueId: string; issueNumber: number; stageName: string; roleName: string }): Promise<StagePreparation>;
  finalizeWorkerArtifact(input: { issueId: string; branch: string; changedFiles: string[] }): Promise<PullRequestResult>;
  releaseVerifiedItem(input: { issueId: string; prNumber: number }): Promise<ReleaseResult>;
}

export class FakeDomainDriver implements DomainDriver {
  readonly metrics = { domain_driver_dispatches: 0 };

  async prepareStage(input: { issueId: string; issueNumber: number; stageName: string; roleName: string }): Promise<StagePreparation> {
    this.metrics.domain_driver_dispatches += 1;
    return {
      worktreePath: `/tmp/northstar/${input.issueId.replace(/[^a-z0-9-]/gi, "-")}`,
      branch: `northstar/${input.issueNumber}-${input.stageName}`,
    };
  }

  async finalizeWorkerArtifact(input: { issueId: string; branch: string; changedFiles: string[] }): Promise<PullRequestResult> {
    this.metrics.domain_driver_dispatches += 1;
    return {
      prNumber: 1,
      prUrl: `https://github.test/${input.issueId}/pull/1`,
      branch: input.branch,
      commitSha: "fake-commit-sha",
    };
  }

  async releaseVerifiedItem(input: { issueId: string; prNumber: number }): Promise<ReleaseResult> {
    this.metrics.domain_driver_dispatches += 1;
    return {
      confirmed: true,
      mergeSha: `merge-${input.prNumber}`,
    };
  }
}
