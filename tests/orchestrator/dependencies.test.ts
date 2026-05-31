import test from "node:test";
import assert from "node:assert/strict";
import { parseIssueDependencyMetadata } from "../../src/orchestrator/dependencies.ts";

test("parses YAML frontmatter dependencies and priority", () => {
  const parsed = parseIssueDependencyMetadata([
    "---",
    "depends_on: [12, 15]",
    "priority: 7",
    "---",
    "Implement the payment flow.",
  ].join("\n"));

  assert.deepEqual(parsed.dependsOn, [12, 15]);
  assert.equal(parsed.priority, 7);
  assert.equal(parsed.source, "frontmatter");
});

test("parses text dependency fallback", () => {
  const parsed = parseIssueDependencyMetadata([
    "Build this after prerequisites.",
    "Depends on: #3, #4",
    "Blocked by: #8",
  ].join("\n"));

  assert.deepEqual(parsed.dependsOn, [3, 4, 8]);
  assert.equal(parsed.priority, 0);
  assert.equal(parsed.source, "text");
});

test("parses hyphenated GitHub dependency markers", () => {
  const parsed = parseIssueDependencyMetadata("Depends-On: #1\nBlocked-By: #2");
  assert.deepEqual(parsed.dependsOn, [1, 2]);
  assert.equal(parsed.source, "text");
});

test("deduplicates and sorts dependency ids by first appearance", () => {
  const parsed = parseIssueDependencyMetadata("Depends on: #9, #9, #2\nBlocked by: #2, #10");
  assert.deepEqual(parsed.dependsOn, [9, 2, 10]);
});

test("returns empty dependency metadata when body has no dependency syntax", () => {
  assert.deepEqual(parseIssueDependencyMetadata("plain issue"), {
    dependsOn: [],
    priority: 0,
    source: "none",
  });
});
