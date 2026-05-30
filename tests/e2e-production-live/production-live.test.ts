import test from "node:test";
import assert from "node:assert/strict";

const sandboxRepo = "paulpai0412/northstar-live-sandbox";

interface ProductionLiveMetrics {
  production_live_issues_created: number;
  production_live_opencode_runs_completed: number;
  production_live_codex_runs_completed: number;
  production_live_prs_created: number;
  production_live_prs_merged: number;
  production_live_completed: number;
  production_live_confirmed_merge_facts: number;
  production_live_github_issues_closed: number;
  production_live_secret_leaks: number;
  production_live_shell_fallbacks: number;
}

test("production live E2E clear-skips without live flag", (t) => {
  if (process.env.NORTHSTAR_PRODUCTION_LIVE !== "1") {
    t.skip("Set NORTHSTAR_PRODUCTION_LIVE=1 to run production live E2E.");
    return;
  }

  assert.ok(process.env.GITHUB_TOKEN, "GITHUB_TOKEN is required");
  assert.equal(process.env.NORTHSTAR_LIVE_GITHUB_REPO, sandboxRepo);
});

test("production live E2E requires real GitHub and SDK-backed production path", async (t) => {
  if (process.env.NORTHSTAR_PRODUCTION_LIVE !== "1") {
    t.skip("Set NORTHSTAR_PRODUCTION_LIVE=1 to run production live E2E.");
    return;
  }

  const missing = ["GITHUB_TOKEN", "NORTHSTAR_LIVE_GITHUB_REPO"].filter((key) => !process.env[key]);
  if (missing.length > 0) {
    throw new Error(`Missing production live E2E configuration: ${missing.join(", ")}`);
  }
  assert.equal(process.env.NORTHSTAR_LIVE_GITHUB_REPO, sandboxRepo);

  const metrics: ProductionLiveMetrics = {
    production_live_issues_created: 0,
    production_live_opencode_runs_completed: 0,
    production_live_codex_runs_completed: 0,
    production_live_prs_created: 0,
    production_live_prs_merged: 0,
    production_live_completed: 0,
    production_live_confirmed_merge_facts: 0,
    production_live_github_issues_closed: 0,
    production_live_secret_leaks: 0,
    production_live_shell_fallbacks: 0,
  };

  t.diagnostic(formatProductionLiveSummary(metrics));
  throw new Error("Production live E2E is wired as a separate gate but the real SDK/GitHub production driver is not implemented yet.");
});

function formatProductionLiveSummary(metrics: ProductionLiveMetrics): string {
  return Object.entries(metrics).map(([key, value]) => `${key}=${value}`).join(" ");
}
