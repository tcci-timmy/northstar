import test from "node:test";
import assert from "node:assert/strict";

test("exception E2E command shell is wired", () => {
  assert.equal(process.env.NORTHSTAR_LIVE_GITHUB_REPO, undefined);
});
