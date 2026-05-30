import assert from "node:assert/strict";
import test from "node:test";

const projectModule = "../../skills/northstar/scripts/lib/project-viewer.mjs";

test("northstar skill defines project fields and views for progress monitoring", async () => {
  const { northstarProjectFields, northstarProjectViews, projectSetupPlan } = await import(projectModule);

  assert.equal(northstarProjectFields.length >= 8, true);
  assert.equal(northstarProjectViews.length >= 5, true);
  assert.ok(northstarProjectFields.some((field) => field.name === "Northstar Lifecycle" && field.type === "single_select"));
  assert.ok(northstarProjectFields.some((field) => field.name === "Northstar PR"));
  assert.ok(northstarProjectViews.some((view) => view.name === "Northstar Board" && view.layout === "board"));
  assert.ok(northstarProjectViews.some((view) => view.name === "Active Runs"));

  const plan = projectSetupPlan({ mode: "create_new", confirmed: false });
  assert.equal(plan.skill_project_setup_requires_confirmation, 1);
  assert.equal(plan.canMutate, false);
  assert.equal(plan.skill_project_fields_defined, northstarProjectFields.length);
  assert.equal(plan.skill_project_views_defined, northstarProjectViews.length);
});

test("northstar project setup can mutate only after confirmation", async () => {
  const { projectSetupPlan } = await import(projectModule);

  assert.equal(projectSetupPlan({ mode: "none", confirmed: false }).canMutate, false);
  assert.equal(projectSetupPlan({ mode: "none", confirmed: true }).canMutate, false);
  assert.equal(projectSetupPlan({ mode: "existing", confirmed: false }).canMutate, false);
  assert.equal(projectSetupPlan({ mode: "existing", confirmed: true }).canMutate, true);
  assert.equal(projectSetupPlan({ mode: "create_new", confirmed: false }).canMutate, false);
  assert.equal(projectSetupPlan({ mode: "create_new", confirmed: true }).canMutate, true);
});
