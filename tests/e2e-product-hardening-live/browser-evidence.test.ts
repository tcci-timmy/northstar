import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { emptyProductHardeningMetrics } from "./metrics.ts";
import {
  isPngSignature,
  isSupportedBrowserVersionOutput,
  writeBrowserEvidence,
} from "./harness.ts";

test("browser evidence writer rejects a fake executable that only prints marker text", async () => {
  const consumerRoot = await mkdtemp(join(tmpdir(), "northstar-product-hardening-browser-"));
  const browserBin = join(consumerRoot, "fake-browser.sh");

  try {
    await writeFile(browserBin, [
      "#!/usr/bin/env sh",
      "case \"$1\" in",
      "  --version) printf '%s\\n' 'not a browser 1.0'; exit 0 ;;",
      "esac",
      "for arg in \"$@\"; do",
      "  case \"$arg\" in",
      "    --screenshot=*) printf '%s\\n' 'png' > \"${arg#--screenshot=}\" ;;",
      "  esac",
      "done",
      "printf '%s\\n' 'product-hardening-live-browser-pass'",
    ].join("\n"));
    await chmod(browserBin, 0o700);

    await assert.rejects(
      () => writeBrowserEvidence({
        consumerRoot,
        runId: `unit-${Date.now()}`,
        issueUrls: ["https://github.com/owner/repo/issues/1"],
        prUrls: ["https://github.com/owner/repo/pull/2"],
        metrics: emptyProductHardeningMetrics(),
        browserBin,
      }),
      /requires Chrome, Chromium, Google Chrome, or Microsoft Edge/,
    );
  } finally {
    await rm(consumerRoot, { recursive: true, force: true });
  }
});

test("PNG signature validation accepts valid PNG bytes and rejects text bytes", () => {
  assert.equal(isPngSignature(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), true);
  assert.equal(isPngSignature(Buffer.from("png\n", "utf8")), false);
});

test("browser version parser accepts known browsers and rejects arbitrary output", () => {
  for (const output of [
    "Chromium 124.0.6367.60",
    "Google Chrome 125.0.6422.112",
    "Chrome 126.0.6478.182",
    "Microsoft Edge 127.0.2651.74",
  ]) {
    assert.equal(isSupportedBrowserVersionOutput(output), true);
  }

  for (const output of [
    "Fake Chrome 1.0",
    "not a browser 1.0",
    "curl 8.5.0",
    "",
  ]) {
    assert.equal(isSupportedBrowserVersionOutput(output), false);
  }
});
