import test from "node:test";
import assert from "node:assert/strict";
import { fullLiveEnabled, requireFullLiveEnv } from "./env.ts";
import { emptyFullLiveMetrics, formatFullLiveSummary, hasFullLiveSecretLeak } from "./metrics.ts";

test("full live env skips when NORTHSTAR_FULL_LIVE is absent", () => {
  assert.equal(fullLiveEnabled({}), false);
});

test("full live env fails with actionable missing fields when enabled", () => {
  assert.throws(
    () => requireFullLiveEnv({ NORTHSTAR_FULL_LIVE: "1" }),
    /Missing full live E2E configuration: GITHUB_TOKEN, NORTHSTAR_LIVE_GITHUB_REPO/,
  );
});

test("full live env requires sandbox repository", () => {
  assert.throws(
    () => requireFullLiveEnv({
      NORTHSTAR_FULL_LIVE: "1",
      GITHUB_TOKEN: "gho_example",
      NORTHSTAR_LIVE_GITHUB_REPO: "paulpai0412/northstar",
    }),
    /NORTHSTAR_LIVE_GITHUB_REPO must be paulpai0412\/northstar-live-sandbox/,
  );
});

test("full live metrics summary includes suite totals and detects secret-shaped values", () => {
  const metrics = emptyFullLiveMetrics();
  metrics.full_live_total_issues_created = 5;
  metrics.full_live_total_completed = 5;
  metrics.full_live_total_prs_merged = 5;
  metrics.full_live_total_fixture_files_created = 5;
  metrics.full_live_total_duration_seconds = 42;

  const summary = formatFullLiveSummary(metrics);

  assert.match(summary, /full_live_total_issues_created=5/);
  assert.match(summary, /full_live_total_completed=5/);
  assert.equal(hasFullLiveSecretLeak("authorization: bearer gho_abc"), true);
  assert.equal(hasFullLiveSecretLeak(summary), false);
});
