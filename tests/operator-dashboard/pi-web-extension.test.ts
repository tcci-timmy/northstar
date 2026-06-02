import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";

const extensionRoot = resolve(import.meta.dirname, "../../integrations/pi-web/components");

const componentFiles = [
  "NorthstarDashboard.tsx",
  "NorthstarBoard.tsx",
  "NorthstarIssueDetail.tsx",
  "NorthstarTimeline.tsx",
  "NorthstarWizard.tsx",
  "NorthstarPiAssistant.tsx",
] as const;

const issueActions = ["start", "reconcile", "release", "retry-sync", "inspect"] as const;

function componentPath(fileName: (typeof componentFiles)[number]): string {
  return resolve(extensionRoot, fileName);
}

function readComponent(fileName: (typeof componentFiles)[number]): string {
  return readFileSync(componentPath(fileName), "utf8");
}

function extractStringSet(source: string, setName: string): string[] {
  const match = source.match(new RegExp(`const ${setName} = new Set(?:<[^>]+>)?\\(\\[([^\\]]*)\\]\\);`));
  assert.ok(match, `Expected ${setName} Set literal`);
  return [...match[1].matchAll(/"([^"]+)"/g)].map((item) => item[1]);
}

test("pi-web extension source contains all Northstar-owned component files", () => {
  for (const fileName of componentFiles) {
    assert.equal(statSync(componentPath(fileName)).isFile(), true, `${fileName} should exist`);
  }
});

test("pi assistant remains a read-only prompt context surface", () => {
  const source = readComponent("NorthstarPiAssistant.tsx");

  assert.doesNotMatch(source, /fetch\s*\(/);
  assert.doesNotMatch(source, /\/wizard\/actions/);
  assert.doesNotMatch(source, /\/issues\//);
  assert.doesNotMatch(source, /<button\b/);
  assert.doesNotMatch(source, /\bonClick\b/);
});

test("wizard posts actions, displays argv, and includes every MVP phase", () => {
  const source = readComponent("NorthstarWizard.tsx");

  assert.match(source, /\/wizard\/actions/);
  assert.match(source, /JSON\.stringify\(\s*plan\.argv\b/);
  for (const phase of ["plan", "setup", "execute", "monitor", "recovery", "report"]) {
    assert.match(source, new RegExp(`"${phase}"`), `Expected ${phase} phase`);
  }
});

test("board uses the exact issue action allowlist and keeps cards as article roots", () => {
  const source = readComponent("NorthstarBoard.tsx");

  assert.deepEqual(extractStringSet(source, "allowedActions"), [...issueActions]);
  assert.match(source, /export type NorthstarIssueAction = "start" \| "reconcile" \| "release" \| "retry-sync" \| "inspect";/);
  assert.match(source, /<article\b/);
  assert.doesNotMatch(source, /<button\b[\s\S]*role="button"[\s\S]*<button\b/);
});

test("dashboard posts issue actions only from the allowlist and confirms releases", () => {
  const source = readComponent("NorthstarDashboard.tsx");

  assert.deepEqual(extractStringSet(source, "allowedActions"), [...issueActions]);
  assert.match(source, /allowedActions\.has\(action\)/);
  assert.match(source, /\/issues\/\$\{encodeURIComponent\(issueId\)\}\/actions/);
  assert.match(source, /method: "POST"/);
  assert.match(source, /window\.confirm\(/);
});
