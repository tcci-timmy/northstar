import test from "node:test";
import assert from "node:assert/strict";
import { emptyLiveE2EMetrics, formatLiveSummary } from "./live-metrics.ts";
import { liveGitHubEnabled, requireLiveGitHubEnv } from "./live-env.ts";

test("live GitHub E2E summary contract", async (t) => {
  if (!liveGitHubEnabled()) {
    t.skip("Set NORTHSTAR_LIVE_GITHUB=1 to run live GitHub E2E.");
    return;
  }

  requireLiveGitHubEnv();
  const metrics = emptyLiveE2EMetrics();
  t.diagnostic(formatLiveSummary(metrics));

  assert.equal(metrics.github_temporary_issues_created, 1);
});
