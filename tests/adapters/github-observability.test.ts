import assert from "node:assert/strict";
import { test } from "node:test";

import {
  GitHubObservabilityAdapter,
  replaceStatusMarker,
} from "../../src/adapters/github/observability.ts";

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

test("issue progress uses fallback label and replaces existing status marker", async () => {
  const patches: unknown[] = [];
  const adapter = new GitHubObservabilityAdapter({
    repo: "owner/repo",
    token: "ghp_token",
    fetch: async (url, init) => {
      if (String(url).endsWith("/issues/6") && init?.method === "GET") {
        return jsonResponse({ body: "<!-- northstar-status -->\nold\n<!-- /northstar-status -->\n\nbody" });
      }
      if (String(url).endsWith("/issues/6") && init?.method === "PATCH") {
        patches.push(JSON.parse(String(init?.body)));
      }
      return jsonResponse({});
    },
  });

  await adapter.syncIssueProgress({
    issueNumber: 6,
    lifecycleState: "custom_state",
    comment: "custom",
    statusMarkdown: "State: custom_state",
  });

  assert.match(JSON.stringify(patches), /State: custom_state/);
  assert.doesNotMatch(JSON.stringify(patches), /\nold\n/);
});

test("PR progress and project field sync are lifecycle-neutral", async () => {
  const comments: unknown[] = [];
  const adapter = new GitHubObservabilityAdapter({
    repo: "owner/repo",
    token: "ghp_token",
    fetch: async (_url, init) => {
      comments.push(init?.body ? JSON.parse(String(init.body)) : undefined);
      return jsonResponse({});
    },
  });

  await adapter.syncPrProgress({ prNumber: 11, body: "Verifier approved" });
  const skipped = await adapter.syncProjectFields({ issueNumber: 5 });
  const synced = await adapter.syncProjectFields({
    issueNumber: 5,
    projectId: "PVT_kwDOAA",
    fields: { Lifecycle: "completed", PR: "https://example.test/pr/11" },
  });

  assert.deepEqual(comments, [{ body: "Verifier approved" }]);
  assert.equal(skipped.status, "skipped");
  assert.equal(skipped.mutates_lifecycle, false);
  assert.equal(synced.status, "success");
  assert.equal(synced.mutates_lifecycle, false);
});

test("status marker helper appends or replaces status block deterministically", () => {
  assert.match(replaceStatusMarker("body", "State: running"), /^<!-- northstar-status -->/);
  assert.equal(
    replaceStatusMarker("before\n<!-- northstar-status -->\nold\n<!-- /northstar-status -->\nafter", "State: completed"),
    "before\n<!-- northstar-status -->\nState: completed\n<!-- /northstar-status -->\nafter",
  );
});

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}
