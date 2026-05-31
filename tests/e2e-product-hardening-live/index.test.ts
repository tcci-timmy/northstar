import assert from "node:assert/strict";
import test from "node:test";
import "./browser-evidence.test.ts";
import {
  productHardeningLiveEnabled,
  requireProductHardeningLiveEnv,
} from "./env.ts";
import {
  assertProductHardeningMetrics,
  emptyProductHardeningMetrics,
  formatProductHardeningSummary,
} from "./metrics.ts";
import { runProductHardeningLiveE2E } from "./harness.ts";

test("product hardening live E2E clear-skips without live flag", (t) => {
  if (!productHardeningLiveEnabled()) {
    t.skip("Set NORTHSTAR_PRODUCT_HARDENING_LIVE=1 with GitHub repo, Project id, and SDK credentials to run product hardening live E2E.");
    return;
  }

  requireProductHardeningLiveEnv();
});

test("env parser reports actionable live configuration gaps", () => {
  assert.throws(
    () => requireProductHardeningLiveEnv({
      NORTHSTAR_PRODUCT_HARDENING_LIVE: "1",
    }),
    /Missing product hardening live E2E configuration: GITHUB_TOKEN, NORTHSTAR_LIVE_GITHUB_REPO, NORTHSTAR_LIVE_GITHUB_PROJECT_ID, SDK credentials/,
  );
});

test("metrics assertion rejects smoke-only or fake live paths", () => {
  const metrics = emptyProductHardeningMetrics();
  metrics.live_issues_created = 5;
  metrics.live_completed_issues = 5;
  metrics.live_prs_merged = 5;
  metrics.live_project_lifecycle_completed = 5;
  metrics.live_project_status_done = 5;
  metrics.live_parallel_active_issue_workers = 2;
  metrics.parallel_overlap_seconds = 1;
  metrics.live_browser_tests_passed = 1;
  metrics.live_smoke_only = 1;

  assert.throws(() => assertProductHardeningMetrics(metrics), /live_smoke_only must equal 0/);
});

test("metrics summary includes every required product hardening metric", () => {
  const summary = formatProductHardeningSummary(emptyProductHardeningMetrics());

  for (const key of [
    "live_issues_created",
    "live_completed_issues",
    "live_prs_merged",
    "live_project_lifecycle_completed",
    "live_project_status_done",
    "live_parallel_active_issue_workers",
    "parallel_overlap_seconds",
    "dependency_order_violations",
    "github_project_status_mismatches",
    "live_browser_tests_passed",
    "live_secret_leaks",
    "live_smoke_only",
    "fake_production_path_used",
  ]) {
    assert.match(summary, new RegExp(`${key}=0`));
  }
});

test("live harness refuses to fake acceptance when live config is incomplete", async () => {
  await assert.rejects(
    () => runProductHardeningLiveE2E({
      repo: "owner/repo",
      projectId: "PVT_kwDOExample",
      token: "gho_example",
      sdkCredentialsAvailable: false,
    }),
    /SDK credentials are required/,
  );
});

test("product hardening live E2E verifies sequential, parallel, Project, and browser evidence", async (t) => {
  if (!productHardeningLiveEnabled()) {
    t.skip("Set NORTHSTAR_PRODUCT_HARDENING_LIVE=1 to run product hardening live E2E.");
    return;
  }

  const env = requireProductHardeningLiveEnv();
  const result = await runProductHardeningLiveE2E(env);

  t.diagnostic(JSON.stringify(result.metrics, null, 2));
  t.diagnostic(`issues=${result.issueUrls.join(",")}`);
  t.diagnostic(`prs=${result.prUrls.join(",")}`);
  t.diagnostic(`browser_evidence=${result.browserEvidencePath}`);

  assertProductHardeningMetrics(result.metrics);
});
