import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { emptyProductHardeningMetrics } from "./metrics.ts";
import { productHardeningEvidenceRoot, writeBrowserEvidence } from "./harness.ts";

test("browser evidence writer records issue and PR evidence without secrets", async () => {
  const consumerRoot = await mkdtemp(join(tmpdir(), "northstar-product-hardening-browser-"));
  const browserBin = join(consumerRoot, "fake-browser.sh");
  await writeFile(browserBin, [
    "#!/usr/bin/env sh",
    "case \"$1\" in",
    "  --version) printf '%s\\n' 'Fake Chrome 1.0'; exit 0 ;;",
    "esac",
    "for arg in \"$@\"; do",
    "  case \"$arg\" in",
    "    --screenshot=*) printf '%s\\n' 'png' > \"${arg#--screenshot=}\" ;;",
    "  esac",
    "done",
    "printf '%s\\n' 'product-hardening-live-browser-pass'",
  ].join("\n"));
  await chmod(browserBin, 0o700);
  const evidencePath = await writeBrowserEvidence({
    consumerRoot,
    runId: `unit-${Date.now()}`,
    issueUrls: ["https://github.com/owner/repo/issues/1"],
    prUrls: ["https://github.com/owner/repo/pull/2"],
    metrics: emptyProductHardeningMetrics(),
    browserBin,
  });
  const content = await readFile(evidencePath, "utf8");

  assert.equal(evidencePath, join(productHardeningEvidenceRoot(consumerRoot), "browser-evidence.json"));
  assert.match(content, /northstar-product-hardening-live-browser-evidence/);
  assert.match(content, /issues\/1/);
  assert.match(content, /pull\/2/);
  assert.doesNotMatch(content, /gh[opsu]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+|sk-[A-Za-z0-9_-]+/i);
  await rm(consumerRoot, { recursive: true, force: true });
});
