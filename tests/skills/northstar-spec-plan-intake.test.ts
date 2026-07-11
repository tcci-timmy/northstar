import assert from "node:assert/strict";
import test from "node:test";

const intakeModule = "../../skills/northstar/scripts/lib/spec-plan-intake.mjs";

const specText = [
  "# Search Completeness Spec",
  "",
  "## Objective",
  "Ship reliable search filtering with visible metrics.",
  "",
  "## Acceptance Criteria",
  "- Filters can be combined by status and owner.",
  "- Empty search states explain the next action.",
  "",
  "## Quantitative Metrics",
  "- search_filter_latency_ms_p95 <= 250",
  "- search_empty_state_helpfulness = 1",
  "",
  "## Required Tests",
  "- node --disable-warning=ExperimentalWarning tests/search/filter.test.ts",
  "",
].join("\n");

const planText = [
  "# Search Completeness Plan",
  "",
  "## Task 1: Build Filter Model",
  "",
  "Objective:",
  "- Create the shared filter model.",
  "",
  "Scope:",
  "- Add parser and serializer for filter query state.",
  "",
  "Files:",
  "- Modify: src/filter-model.ts",
  "- Modify/Test: tests/search/filter-model.test.ts",
  "",
  "TDD Steps:",
  "- [ ] Step 1 (RED): write failing filter model tests.",
  "- [ ] Step 2 (GREEN): implement filter parser/serializer.",
  "",
  "Code Snippets:",
  "- export function parseFilterQuery(input) { return input; }",
  "",
  "Acceptance Criteria:",
  "- Filter state round-trips through URL params.",
  "- Invalid filter values are ignored.",
  "",
  "Quantitative Metrics:",
  "- filter_model_roundtrip_coverage = 1",
  "",
  "Required Tests:",
  "- node --disable-warning=ExperimentalWarning tests/search/filter-model.test.ts",
  "",
  "## Task 2: Render Search Results",
  "",
  "Depends-On: Task 1",
  "",
  "Objective:",
  "- Render filtered result rows and empty states.",
  "",
  "Scope:",
  "- Connect the filter model to result rendering.",
  "",
  "Files:",
  "- Modify: src/search-results.ts",
  "- Modify/Test: tests/search/results.test.ts",
  "",
  "TDD Steps:",
  "- [ ] Step 1 (RED): write failing render tests.",
  "- [ ] Step 2 (GREEN): implement result rendering.",
  "",
  "Code Snippets:",
  "- export function renderSearchResults(rows) { return rows; }",
  "",
  "Acceptance Criteria:",
  "- Matching rows update when filters change.",
  "- Empty results show recovery copy.",
  "",
  "Quantitative Metrics:",
  "- search_result_render_latency_ms_p95 <= 250",
  "",
  "Required Tests:",
  "- node --disable-warning=ExperimentalWarning tests/search/results.test.ts",
  "",
].join("\n");

test("northstar spec plan intake generates dry-run issue drafts from detailed plan tasks", async () => {
  const { generateIssueDraftsFromSpecPlan } = await import(intakeModule);

  const result = generateIssueDraftsFromSpecPlan({
    specText,
    planText,
    specPath: "docs/specs/search.md",
    planPath: "docs/plans/search.md",
    repo: "owner/repo",
  });

  assert.equal(result.mode, "dry-run");
  assert.equal(result.canMutate, false);
  assert.equal(result.issueDrafts.length, 2);
  assert.equal(result.metrics.spec_plan_inputs_validated, 1);
  assert.equal(result.metrics.issue_acceptance_criteria_present, 1);
  assert.equal(result.metrics.issue_quantitative_metrics_present, 1);
  assert.equal(result.metrics.dependency_graph_edges, 1);
  assert.equal(result.metrics.dependency_graph_cycles, 0);

  for (const section of [
    "## Objective",
    "## Scope",
    "## Files To Touch",
    "## TDD Plan",
    "## Candidate Code Snippets",
    "## Acceptance Criteria",
    "## Quantitative Metrics",
    "## Required Tests",
  ]) {
    assert.match(result.issueDrafts[0].body, new RegExp(section.replaceAll("#", "\\#")));
  }
  assert.match(result.issueDrafts[1].body, /## Dependencies\nDepends-On: #1/);
});

test("northstar spec plan intake rejects tasks without Files/TDD/Code sections", async () => {
  const { generateIssueDraftsFromSpecPlan } = await import(intakeModule);

  assert.throws(
    () => generateIssueDraftsFromSpecPlan({
      specText,
      planText: "# Incomplete\n\n## Task 1: Missing Details\n\nObjective:\n- vague objective\n",
      specPath: "docs/specs/search.md",
      planPath: "docs/plans/incomplete.md",
      repo: "owner/repo",
    }),
    (error) => error?.code === "NORTHSTAR_SPEC_PLAN_TASK_DETAIL_REQUIRED",
  );
});

test("northstar spec plan intake rejects missing non-create file targets when repo files are provided", async () => {
  const { generateIssueDraftsFromSpecPlan } = await import(intakeModule);

  const invalidPlan = [
    "# File Target Plan",
    "",
    "## Task 1: Bad file target",
    "",
    "Objective:",
    "- verify file target gate.",
    "",
    "Files:",
    "- Modify: src/does-not-exist.ts",
    "",
    "TDD Steps:",
    "- [ ] Step 1 (RED): write failing test.",
    "",
    "Code Snippets:",
    "- export const value = 1;",
    "",
    "Acceptance Criteria:",
    "- file target is validated.",
    "",
    "Quantitative Metrics:",
    "- file_target_validated = 1",
    "",
    "Required Tests:",
    "- npm test",
    "",
  ].join("\n");

  assert.throws(
    () => generateIssueDraftsFromSpecPlan({
      specText,
      planText: invalidPlan,
      specPath: "docs/specs/search.md",
      planPath: "docs/plans/bad-file.md",
      repo: "owner/repo",
      repoFiles: ["src/exists.ts", "tests/exists.test.ts"],
    }),
    (error) => error?.code === "NORTHSTAR_SPEC_PLAN_FILE_TARGET_INVALID"
      && /does-not-exist/.test(error.message),
  );
});

test("northstar spec plan intake keeps spec fallback sections for acceptance and metrics", async () => {
  const { generateIssueDraftsFromSpecPlan } = await import(intakeModule);

  const fallbackPlan = [
    "# Spec Fallback Plan",
    "",
    "## Task 1: Build Search Contracts",
    "",
    "Objective:",
    "- Wire the work to the spec fallback sections.",
    "",
    "Scope:",
    "- Create shared contracts for search filtering.",
    "",
    "Files:",
    "- Modify: src/search-contracts.ts",
    "",
    "TDD Steps:",
    "- [ ] Step 1 (RED): write failing contract tests.",
    "",
    "Code Snippets:",
    "- export const SEARCH_CONTRACT_VERSION = 1;",
    "",
  ].join("\n");

  const result = generateIssueDraftsFromSpecPlan({
    specText,
    planText: fallbackPlan,
    specPath: "docs/specs/search.md",
    planPath: "docs/plans/search-fallback.md",
    repo: "owner/repo",
  });

  const body = result.issueDrafts[0].body;
  assert.match(body, /## Acceptance Criteria\n- Filters can be combined by status and owner\./);
  assert.match(body, /## Quantitative Metrics\n- search_filter_latency_ms_p95 <= 250/);
});

test("northstar spec plan intake marks missing substantive acceptance and metrics as not specified", async () => {
  const { generateIssueDraftsFromSpecPlan } = await import(intakeModule);

  const result = generateIssueDraftsFromSpecPlan({
    specText: ["# Empty Spec", "", "## Objective", "Track missing sections.", ""].join("\n"),
    planText: [
      "# Empty Section Plan",
      "",
      "## Task 1: Missing Acceptance Details",
      "",
      "Objective:",
      "- Show generated headers alone do not count.",
      "",
      "Files:",
      "- Modify: src/empty.ts",
      "",
      "TDD Steps:",
      "- [ ] Step 1 (RED): write failing empty-state test.",
      "",
      "Code Snippets:",
      "- export const EMPTY = true;",
      "",
    ].join("\n"),
    specPath: "docs/specs/empty.md",
    planPath: "docs/plans/empty.md",
    repo: "owner/repo",
  });

  assert.match(result.issueDrafts[0].body, /## Acceptance Criteria\nNot specified\./);
  assert.match(result.issueDrafts[0].body, /## Quantitative Metrics\nNot specified\./);
  assert.equal(result.metrics.issue_acceptance_criteria_present, 0);
  assert.equal(result.metrics.issue_quantitative_metrics_present, 0);
});

test("northstar spec plan intake emits dependency markers using generated issue order for non-contiguous task numbers", async () => {
  const { generateIssueDraftsFromSpecPlan } = await import(intakeModule);

  const nonContiguousPlan = [
    "# Non-Contiguous Plan",
    "",
    "## Task 10: First Generated Issue",
    "",
    "Files:",
    "- Modify: src/task-ten.ts",
    "",
    "TDD Steps:",
    "- [ ] Step 1 (RED): write failing task ten test.",
    "",
    "Code Snippets:",
    "- export const taskTenReady = true;",
    "",
    "Acceptance Criteria:",
    "- First issue is generated from task ten.",
    "",
    "Quantitative Metrics:",
    "- task_ten_ready = 1",
    "",
    "Required Tests:",
    "- node tests/task-ten.test.ts",
    "",
    "## Task 20: Second Generated Issue",
    "",
    "Depends-On: Task 10",
    "",
    "Files:",
    "- Modify: src/task-twenty.ts",
    "",
    "TDD Steps:",
    "- [ ] Step 1 (RED): write failing task twenty test.",
    "",
    "Code Snippets:",
    "- export const taskTwentyReady = true;",
    "",
    "Acceptance Criteria:",
    "- Second issue depends on the first generated issue.",
    "",
    "Quantitative Metrics:",
    "- task_twenty_ready = 1",
    "",
    "Required Tests:",
    "- node tests/task-twenty.test.ts",
    "",
  ].join("\n");

  const result = generateIssueDraftsFromSpecPlan({
    specText,
    planText: nonContiguousPlan,
    specPath: "docs/specs/search.md",
    planPath: "docs/plans/non-contiguous.md",
    repo: "owner/repo",
  });

  assert.deepEqual(result.dependencyGraph.edges, [{ from: "Task 20", to: "Task 10" }]);
  assert.match(result.issueDrafts[1].body, /## Dependencies\nDepends-On: #1/);
});

test("northstar spec plan intake requires explicit confirmation before apply mode can mutate", async () => {
  const { generateIssueDraftsFromSpecPlan } = await import(intakeModule);

  assert.throws(
    () => generateIssueDraftsFromSpecPlan({
      specText,
      planText,
      specPath: "docs/specs/search.md",
      planPath: "docs/plans/search.md",
      repo: "owner/repo",
      mode: "apply",
    }),
    (error) => error?.code === "NORTHSTAR_SPEC_PLAN_APPLY_REQUIRES_CONFIRMATION",
  );

  const result = generateIssueDraftsFromSpecPlan({
    specText,
    planText,
    specPath: "docs/specs/search.md",
    planPath: "docs/plans/search.md",
    repo: "owner/repo",
    projectId: "PVT_kwDOExample",
    mode: "apply",
    confirmed: true,
  });

  assert.equal(result.mode, "apply");
  assert.equal(result.canMutate, true);
  assert.equal(result.metrics.apply_requires_confirmation, 1);
});

test("northstar spec plan intake detects dependency cycles", async () => {
  const { generateIssueDraftsFromSpecPlan } = await import(intakeModule);

  const cyclicPlanText = [
    "# Cyclic Plan",
    "",
    "## Task 1: First",
    "Depends-On: Task 2",
    "",
    "Files:",
    "- Modify: src/first.ts",
    "",
    "TDD Steps:",
    "- [ ] Step 1 (RED): write failing first test.",
    "",
    "Code Snippets:",
    "- export const first = true;",
    "",
    "Acceptance Criteria:",
    "- First task is tracked.",
    "",
    "Quantitative Metrics:",
    "- first_metric = 1",
    "",
    "Required Tests:",
    "- node tests/first.test.ts",
    "",
    "## Task 2: Second",
    "Depends-On: Task 1",
    "",
    "Files:",
    "- Modify: src/second.ts",
    "",
    "TDD Steps:",
    "- [ ] Step 1 (RED): write failing second test.",
    "",
    "Code Snippets:",
    "- export const second = true;",
    "",
    "Acceptance Criteria:",
    "- Second task is tracked.",
    "",
    "Quantitative Metrics:",
    "- second_metric = 1",
    "",
    "Required Tests:",
    "- node tests/second.test.ts",
    "",
  ].join("\n");

  assert.throws(
    () => generateIssueDraftsFromSpecPlan({
      specText,
      planText: cyclicPlanText,
      specPath: "docs/specs/search.md",
      planPath: "docs/plans/cyclic.md",
      repo: "owner/repo",
      mode: "apply",
      confirmed: true,
    }),
    (error) => error?.code === "NORTHSTAR_SPEC_PLAN_DEPENDENCY_CYCLE",
  );
});

test("northstar spec plan intake rejects secret-shaped values", async () => {
  const { generateIssueDraftsFromSpecPlan } = await import(intakeModule);

  assert.throws(
    () => generateIssueDraftsFromSpecPlan({
      specText,
      planText: `${planText}\n\n## Task 3: Never Leak ghp_1234567890abcdefghijklmnopqrstuvwxyzABCD\n\nFiles:\n- Modify: src/leak.ts\n\nTDD Steps:\n- [ ] Step 1 (RED): write failing test.\n\nCode Snippets:\n- export const leaked = true;`,
      specPath: "docs/specs/search.md",
      planPath: "docs/plans/search.md",
      repo: "owner/repo",
    }),
    (error) => error?.code === "NORTHSTAR_SPEC_PLAN_SECRET_LEAK_DETECTED",
  );
});

test("northstar spec plan intake rejects OpenAI-style secret-shaped values", async () => {
  const { generateIssueDraftsFromSpecPlan } = await import(intakeModule);

  assert.throws(
    () => generateIssueDraftsFromSpecPlan({
      specText,
      planText: `${planText}\n\n## Task 3: Never Leak sk-abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMN123456\n\nFiles:\n- Modify: src/leak.ts\n\nTDD Steps:\n- [ ] Step 1 (RED): write failing test.\n\nCode Snippets:\n- export const leaked = true;`,
      specPath: "docs/specs/search.md",
      planPath: "docs/plans/search.md",
      repo: "owner/repo",
    }),
    (error) => error?.code === "NORTHSTAR_SPEC_PLAN_SECRET_LEAK_DETECTED",
  );
});

test("northstar spec plan intake accepts long non-secret prose", async () => {
  const { generateIssueDraftsFromSpecPlan } = await import(intakeModule);

  const result = generateIssueDraftsFromSpecPlan({
    specText,
    planText: `${planText}\n\nImplementation note: abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMN is a public correlation label, not a credential.`,
    specPath: "docs/specs/search.md",
    planPath: "docs/plans/search.md",
    repo: "owner/repo",
  });

  assert.equal(result.issueDrafts.length > 0, true);
});
