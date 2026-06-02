import test from "node:test";
import assert from "node:assert/strict";
import {
  buildInitialWizardState,
  generateWizardCommandPlan,
  reduceWizardAction,
} from "../../src/operator-dashboard/wizard.ts";

test("initial wizard state exposes all northstar phases and starts at plan", () => {
  const state = buildInitialWizardState({
    projectId: "northstar-test",
    configPath: "/repo/.northstar.yaml",
    hasConfig: false,
    hostAdapter: "codex",
    issueCount: 0,
    activeIssueCount: 0,
    hasRetryableFailures: false,
    planIssuesCliAvailable: false,
  });

  assert.equal(state.currentPhase, "plan");
  assert.deepEqual(state.phases.map((phase) => phase.phase), ["plan", "setup", "execute", "monitor", "recovery", "report"]);
  assert.equal(state.phases.find((phase) => phase.phase === "setup")?.status, "ready");
  assert.equal(state.nextRecommendedAction, "Generate a plan command or move to setup for an existing GitHub issue workflow.");
});

test("wizard setup plan preserves codex opencode and pi host adapter choices", () => {
  const plan = generateWizardCommandPlan({
    phase: "setup",
    configPath: "/repo/.northstar.yaml",
    hostAdapter: "pi",
    options: { selectedHostAdapter: "opencode" },
  });

  assert.equal(plan.phase, "setup");
  assert.equal(plan.risk, "medium");
  assert.equal(plan.requiresConfirmation, true);
  assert.deepEqual(plan.argv, ["node", "skills/northstar/scripts/doctor.mjs", "--config", "/repo/.northstar.yaml"]);
  assert.match(plan.expectedEffects.join("\n"), /Host adapter choices remain codex, opencode, and pi/);
});

test("wizard create issues plan is blocked when production plan-issues cli is absent", () => {
  const state = buildInitialWizardState({
    projectId: "northstar-test",
    configPath: "/repo/.northstar.yaml",
    hasConfig: true,
    hostAdapter: "codex",
    issueCount: 0,
    activeIssueCount: 0,
    hasRetryableFailures: false,
    planIssuesCliAvailable: false,
  });

  const next = reduceWizardAction(state, {
    action: "generate_command_plan",
    phase: "plan",
    options: { mode: "create_issues", specPath: "docs/spec.md", planPath: "docs/plan.md" },
  });

  assert.equal(next.phases.find((phase) => phase.phase === "plan")?.status, "blocked");
  assert.match(next.confirmationGates[0].reason, /production northstar plan-issues CLI is not available/);
  assert.equal(next.commandPlans[0].requiresConfirmation, true);
  assert.equal(next.commandPlans[0].risk, "high");
});

test("wizard execute plan requires confirmation before dispatching workers", () => {
  const plan = generateWizardCommandPlan({
    phase: "execute",
    configPath: "/repo/.northstar.yaml",
    issueId: "github:42",
    hostAdapter: "pi",
    options: { mode: "single_issue" },
  });

  assert.deepEqual(plan.argv, ["node", "--run", "northstar", "--", "start", "--config", "/repo/.northstar.yaml", "--issue", "42"]);
  assert.equal(plan.risk, "medium");
  assert.equal(plan.requiresConfirmation, true);
  assert.match(plan.expectedEffects.join("\n"), /Dispatch one Northstar worker through the configured host adapter pi/);
});
