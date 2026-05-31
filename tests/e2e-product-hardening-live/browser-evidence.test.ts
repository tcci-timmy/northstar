import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { emptyProductHardeningMetrics } from "./metrics.ts";
import {
  assertBrowserEvidenceMetadata,
  parsePngDimensions,
  writeBrowserEvidence,
} from "./harness.ts";

test("browser evidence writer rejects a fake executable that prints Chrome-like evidence", async () => {
  const consumerRoot = await mkdtemp(join(tmpdir(), "northstar-product-hardening-browser-"));
  const browserBin = join(consumerRoot, "fake-browser.sh");

  try {
    await writeFile(browserBin, [
      "#!/usr/bin/env sh",
      "case \"$1\" in",
      "  --version) printf '%s\\n' 'Google Chrome 125.0.6422.112'; exit 0 ;;",
      "esac",
      "for arg in \"$@\"; do",
      "  case \"$arg\" in",
      "    --screenshot=*) printf '\\211PNG\\015\\012\\032\\012' > \"${arg#--screenshot=}\" ;;",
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
      /requires browser automation evidence|did not expose a DevTools endpoint|exited before automation/,
    );
  } finally {
    await rm(consumerRoot, { recursive: true, force: true });
  }
});

test("PNG IHDR parser rejects signature-only PNG and accepts valid dimensions", () => {
  assert.equal(parsePngDimensions(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), null);
  assert.deepEqual(parsePngDimensions(validMinimalPng(3, 2)), { width: 3, height: 2 });
});

test("browser evidence metadata requires automation source, DOM assertion, and screenshot dimensions", () => {
  const valid = {
    source: "cdp",
    browser_name: "Chrome",
    browser_version: "125.0.6422.112",
    dom_assertion: {
      selector: "[data-testid='product-hardening-live-browser-pass']",
      expected_text: "product-hardening-live-browser-pass",
      actual_text: "product-hardening-live-browser-pass",
      passed: true,
    },
    screenshot: {
      path: "/tmp/browser-evidence.png",
      width: 1280,
      height: 800,
    },
  };

  assert.doesNotThrow(() => assertBrowserEvidenceMetadata(valid));
  assert.throws(() => assertBrowserEvidenceMetadata({ ...valid, source: "stdout" }), /automation source/);
  assert.throws(() => assertBrowserEvidenceMetadata({ ...valid, dom_assertion: { ...valid.dom_assertion, passed: false } }), /DOM assertion/);
  assert.throws(() => assertBrowserEvidenceMetadata({ ...valid, screenshot: { ...valid.screenshot, width: 0 } }), /screenshot dimensions/);
});

function validMinimalPng(width: number, height: number): Buffer {
  const png = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png, 0);
  png.writeUInt32BE(13, 8);
  png.write("IHDR", 12, "ascii");
  png.writeUInt32BE(width, 16);
  png.writeUInt32BE(height, 20);
  png[24] = 8;
  png[25] = 2;
  png[26] = 0;
  png[27] = 0;
  png[28] = 0;
  png.writeUInt32BE(0, 29);
  return png;
}
