import assert from "node:assert/strict";
import { test } from "node:test";

import { GitHubObservabilityAdapter } from "../../src/adapters/github/observability.ts";

test("issue observability syncs state label, progress comment, and body marker", async () => {
  const requests: Array<{ url: string; method: string; body?: unknown }> = [];
  const adapter = new GitHubObservabilityAdapter({
    repo: "owner/repo",
    token: "ghp_token",
    fetch: async (url, init) => {
      requests.push({ url: String(url), method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (String(url).includes("/issues/5") && init?.method === "GET") return jsonResponse({ body: "user body" });
      return jsonResponse({});
    },
  });

  await adapter.syncIssueProgress({
    issueNumber: 5,
    lifecycleState: "running",
    comment: "Northstar running issue_worker",
    statusMarkdown: "State: running",
  });

  assert.equal(requests.some((item) => item.url.endsWith("/issues/5/labels")), true);
  assert.equal(requests.some((item) => item.url.endsWith("/issues/5/comments")), true);
  assert.equal(requests.some((item) => item.method === "PATCH" && JSON.stringify(item.body).includes("northstar-status")), true);
});

test("projection failure is retryable and does not mutate lifecycle", async () => {
  const adapter = new GitHubObservabilityAdapter({
    repo: "owner/repo",
    token: "ghp_token",
    fetch: async () => new Response("ghp_secret", { status: 500 }),
    now: () => "2026-05-30T00:00:00.000Z",
  });

  const result = await adapter.trySyncIssueProgress({
    issueNumber: 5,
    lifecycleState: "running",
    comment: "comment",
    statusMarkdown: "state",
  });

  assert.equal(result.status, "failed");
  assert.equal(result.projection_target, "github_observability");
  assert.equal(result.mutates_lifecycle, false);
  assert.doesNotMatch(result.last_error, /ghp_secret/);
});

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}
