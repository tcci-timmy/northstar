import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { emptyProductHardeningMetrics } from "./metrics.ts";
import { writeBrowserEvidence } from "./harness.ts";

test("browser evidence writer records issue and PR evidence without secrets", async () => {
  const evidencePath = await writeBrowserEvidence({
    runId: `unit-${Date.now()}`,
    issueUrls: ["https://github.com/owner/repo/issues/1"],
    prUrls: ["https://github.com/owner/repo/pull/2"],
    metrics: emptyProductHardeningMetrics(),
  });
  const content = await readFile(evidencePath, "utf8");

  assert.match(content, /northstar-product-hardening-live-browser-evidence/);
  assert.match(content, /issues\/1/);
  assert.match(content, /pull\/2/);
  assert.doesNotMatch(content, /gh[opsu]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+|sk-[A-Za-z0-9_-]+/i);
});
