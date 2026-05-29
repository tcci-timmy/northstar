import test from "node:test";
import assert from "node:assert/strict";
import { emptyLiveE2EMetrics, formatLiveSummary } from "./live-metrics.ts";
import { liveSdkEnabled } from "./live-env.ts";

test("live SDK E2E summary contract", async (t) => {
  if (!liveSdkEnabled("opencode") && !liveSdkEnabled("codex")) {
    t.skip("Set NORTHSTAR_LIVE_OPENCODE=1 and NORTHSTAR_LIVE_CODEX=1 to run live SDK E2E.");
    return;
  }

  const metrics = emptyLiveE2EMetrics();
  t.diagnostic(formatLiveSummary(metrics));

  assert.equal(metrics.sdk_packages_loaded, 2);
});
