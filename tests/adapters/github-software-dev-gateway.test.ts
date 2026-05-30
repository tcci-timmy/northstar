import assert from "node:assert/strict";
import { test } from "node:test";

import { GitHubSoftwareDevGateway } from "../../src/adapters/github/software-dev-gateway.ts";

test("creates or reuses pull request for branch", async () => {
  const calls: Array<{ path: string; method: string }> = [];
  const gateway = new GitHubSoftwareDevGateway({
    repo: "owner/repo",
    token: "ghp_token",
    fetch: async (url, init) => {
      calls.push({ path: String(url), method: init?.method ?? "GET" });
      if (String(url).includes("/pulls?")) {
        return jsonResponse([{ number: 9, html_url: "https://github.com/owner/repo/pull/9" }]);
      }
      return jsonResponse({});
    },
  });

  const pr = await gateway.createOrReusePullRequest({
    title: "Issue 1",
    head: "northstar/issue-1-a",
    base: "main",
    body: "body",
  });

  assert.equal(pr.number, 9);
  assert.equal(pr.reused, true);
  assert.equal(calls.some((call) => call.method === "POST"), false);
});

test("confirmed merge requires merge sha", async () => {
  const gateway = new GitHubSoftwareDevGateway({
    repo: "owner/repo",
    token: "ghp_token",
    fetch: async () => jsonResponse({ merged: true }),
  });

  await assert.rejects(() => gateway.mergePullRequest({ number: 1, commit_title: "merge" }), /MERGE_SHA_MISSING/);
});

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}
