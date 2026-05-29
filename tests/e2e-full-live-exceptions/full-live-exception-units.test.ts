import test from "node:test";
import assert from "node:assert/strict";
import {
  fullLiveExceptionsEnabled,
  fullLiveExceptionLayerSelected,
  requireFullLiveExceptionEnv,
} from "./env.ts";
import {
  emptyFullLiveExceptionMetrics,
  formatFullLiveExceptionSummary,
  hasFullLiveExceptionSecretLeak,
  markFullLiveExceptionRequirementCovered,
  mergeFullLiveExceptionMetrics,
} from "./metrics.ts";
import { buildFullLiveExceptionGateCommands } from "./run-full-live-exception-gates.ts";

test("full live exception env skips when flag is absent", () => {
  assert.equal(fullLiveExceptionsEnabled({}), false);
});

test("full live exception env fails with actionable missing fields when enabled", () => {
  assert.throws(
    () => requireFullLiveExceptionEnv({ NORTHSTAR_FULL_LIVE_EXCEPTIONS: "1" }),
    /Missing full live exception E2E configuration: GITHUB_TOKEN, NORTHSTAR_LIVE_GITHUB_REPO/,
  );
});

test("full live exception env requires sandbox repository", () => {
  assert.throws(
    () => requireFullLiveExceptionEnv({
      NORTHSTAR_FULL_LIVE_EXCEPTIONS: "1",
      GITHUB_TOKEN: "gho_example",
      NORTHSTAR_LIVE_GITHUB_REPO: "paulpai0412/northstar",
    }),
    /NORTHSTAR_LIVE_GITHUB_REPO must be paulpai0412\/northstar-live-sandbox/,
  );
});

test("full live exception layer filter can isolate one layer", () => {
  assert.equal(fullLiveExceptionLayerSelected("github", {}), true);
  assert.equal(fullLiveExceptionLayerSelected("github", { NORTHSTAR_FULL_LIVE_EXCEPTION_LAYER: "" }), true);
  assert.equal(fullLiveExceptionLayerSelected("github", { NORTHSTAR_FULL_LIVE_EXCEPTION_LAYER: "github" }), true);
  assert.equal(fullLiveExceptionLayerSelected("codex", { NORTHSTAR_FULL_LIVE_EXCEPTION_LAYER: "github" }), false);
});

test("full live exception metrics track FLX and EX mapping coverage", () => {
  const metrics = emptyFullLiveExceptionMetrics();
  markFullLiveExceptionRequirementCovered(metrics, "FLX-01");
  markFullLiveExceptionRequirementCovered(metrics, "FLX-06");
  markFullLiveExceptionRequirementCovered(metrics, "FLX-14");
  metrics.full_live_exception_scenarios_total = 3;
  metrics.full_live_exception_scenarios_passed = 3;
  metrics.full_live_exception_live_github_cases = 2;
  metrics.full_live_exception_recovery_completed_cases = 1;
  metrics.full_live_exception_prs_created = 1;
  metrics.full_live_exception_prs_merged = 1;

  const summary = formatFullLiveExceptionSummary(metrics);

  assert.equal(metrics.full_live_exception_requirements_total, 18);
  assert.equal(metrics.full_live_exception_requirements_covered, 3);
  assert.equal(metrics.full_live_exception_ex_mappings_total, 14);
  assert.ok(metrics.full_live_exception_ex_mappings_covered >= 3);
  assert.match(summary, /full_live_exception_requirements_total=18/);
  assert.match(summary, /full_live_exception_scenarios_passed=3\/3/);
});

test("full live exception metrics merge layer results without losing coverage", () => {
  const github = emptyFullLiveExceptionMetrics();
  markFullLiveExceptionRequirementCovered(github, "FLX-01");
  github.full_live_exception_live_github_cases = 1;

  const codex = emptyFullLiveExceptionMetrics();
  markFullLiveExceptionRequirementCovered(codex, "FLX-10");
  codex.full_live_exception_live_codex_cases = 1;

  const merged = mergeFullLiveExceptionMetrics([github, codex], 99);

  assert.equal(merged.full_live_exception_requirements_covered, 2);
  assert.equal(merged.full_live_exception_live_github_cases, 1);
  assert.equal(merged.full_live_exception_live_codex_cases, 1);
  assert.equal(merged.full_live_exception_duration_seconds, 99);
});

test("full live exception summary detects secret-shaped values", () => {
  const metrics = emptyFullLiveExceptionMetrics();
  const summary = formatFullLiveExceptionSummary(metrics);

  assert.equal(hasFullLiveExceptionSecretLeak("authorization: bearer gho_abc12345678901234567890"), true);
  assert.equal(hasFullLiveExceptionSecretLeak("OPENAI_API_KEY=sk-abc123456789"), true);
  assert.equal(hasFullLiveExceptionSecretLeak(summary), false);
});

test("full live exception aggregate runner uses argv arrays for layer commands", () => {
  const commands = buildFullLiveExceptionGateCommands("npm");

  assert.deepEqual(commands, [
    { command: "npm", args: ["run", "test:e2e:full-live:exceptions:github"] },
    { command: "npm", args: ["run", "test:e2e:full-live:exceptions:codex"] },
    { command: "npm", args: ["run", "test:e2e:full-live:exceptions:recovery"] },
  ]);
  assert.equal(JSON.stringify(commands).includes("&&"), false);
});
