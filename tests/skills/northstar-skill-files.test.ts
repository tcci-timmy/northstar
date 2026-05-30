import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import test from "node:test";

const repoRoot = resolve(import.meta.dirname, "../..");

test("northstar skill source files and package scripts exist", async () => {
  const skill = await readFile(join(repoRoot, "skills/northstar/SKILL.md"), "utf8");
  const readme = await readFile(join(repoRoot, "skills/northstar/README.md"), "utf8");
  const configTemplate = await readFile(join(repoRoot, "skills/northstar/templates/northstar.yaml"), "utf8");
  const workflowTemplate = await readFile(join(repoRoot, "skills/northstar/templates/workflow.issue-to-pr-release.yaml"), "utf8");
  const pkg = JSON.parse(await readFile(join(repoRoot, "package.json"), "utf8"));

  assert.match(skill, /Northstar Global Skill/);
  assert.match(skill, /setup this repo/i);
  assert.match(skill, /recover stuck issues/i);
  assert.match(readme, /npm run skill:sync/);
  assert.match(configTemplate, /__PROJECT_ROOT__/);
  assert.match(configTemplate, /auto_release: true/);
  assert.match(configTemplate, /project:\n    enabled: false/);
  assert.match(workflowTemplate, /issue_to_pr_release/);
  assert.equal(pkg.scripts["skill:sync"], "node skills/northstar/scripts/sync-global.mjs");
  assert.equal(pkg.scripts["skill:doctor"], "node skills/northstar/scripts/doctor.mjs");
  assert.equal(pkg.scripts["skill:render-config"], "node skills/northstar/scripts/render-config.mjs");
});
