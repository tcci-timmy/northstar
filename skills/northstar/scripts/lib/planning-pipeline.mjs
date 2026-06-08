const sectionNames = Object.freeze([
  "Acceptance Criteria",
  "Quantitative Metrics",
  "Required Tests",
]);
const grillSkillLineage = Object.freeze(["northstar:planning-grill"]);
const specSkillLineage = Object.freeze(["northstar:planning-spec"]);
const implementationPlanSkillLineage = Object.freeze(["northstar:implementation-planning"]);
const grillContract = Object.freeze({
  asksOneQuestionAtATime: true,
  resolvesDecisionTreeBranches: true,
  exploresCodebaseWhenQuestionIsAnswerableByCode: true,
  requiresApprovalBeforeImplementation: true,
});
const prdContract = Object.freeze({
  interviewsUserAgain: false,
  synthesizesExistingContext: true,
  includesMajorModules: true,
  looksForDeepModules: true,
});
const implementationPlanContract = Object.freeze({
  usesCheckboxSteps: true,
  includesExactCommands: true,
  includesExpectedOutcomes: true,
  decomposesIntoBiteSizedTasks: true,
  mapsSpecToRuntimeWorkflow: true,
  definesIssueSlicingHints: true,
  includesNorthstarCliGates: true,
  includesEvidenceAndProjectProjection: true,
});

export function generatePlanningGrill(input = {}) {
  const briefText = nonEmptyString(input.briefText, "briefText");
  assertNoSecretShape(briefText);
  const title = titleFromMarkdown(briefText, "Northstar Project");
  const missing = sectionNames.filter((name) => !extractSection(briefText, name));
  const uiRelated = isUiDesignTopic(briefText);
  const questions = [
    ...missing.map((name) => ({
      id: slug(`missing-${name}`),
      prompt: `What should the ${name.toLowerCase()} be?`,
      reason: `${name} is required before generating a reliable Northstar plan.`,
    })),
    {
      id: "execution-evidence",
      prompt: "What runtime or browser evidence must prove completion?",
      reason: "Northstar issue execution needs auditable acceptance evidence.",
    },
    {
      id: "dependency-order",
      prompt: "Which work must happen first, and which tasks can run in parallel?",
      reason: "The generated issue graph must avoid ambiguous scheduling.",
    },
    ...(uiRelated ? [
      {
        id: "ui-screen-inventory",
        prompt: "Which UI screens/surfaces are in scope, and what is each screen's primary purpose?",
        reason: "A complete UI design spec needs explicit screen inventory and ownership.",
      },
      {
        id: "ui-layout-style",
        prompt: "What layout/style system should be used (navigation, spacing scale, typography, component density)?",
        reason: "UI implementation planning requires stable visual-system decisions.",
      },
      {
        id: "ui-state-interaction",
        prompt: "Which UI states and interactions must be designed (loading/empty/error/success/focus/keyboard/motion)?",
        reason: "Write-plans style TDD requires explicit state matrix and interaction coverage.",
      },
      {
        id: "ui-ascii-wireframe",
        prompt: "Provide or confirm ASCII wireframes for key screens so implementation tasks can map files and tests precisely.",
        reason: "ASCII wireframes make UI intent explicit in terminal-first planning flows.",
      },
    ] : []),
  ];
  const uniqueQuestions = uniqueById(questions);
  const markdown = [
    "# Northstar Planning Grill",
    "",
    `Source: ${input.briefPath ?? "inline brief"}`,
    `Project: ${title}`,
    "",
    "## Questions",
    ...uniqueQuestions.map((question, index) => `${index + 1}. ${question.prompt}\n   Reason: ${question.reason}`),
    "",
    ...(uiRelated ? [
      "## UI Design Drill-Down (ASCII-friendly)",
      "When the feature includes UI/UX scope, collect these artifacts during grill:",
      "- Screen inventory and navigation paths",
      "- Component/style decisions",
      "- State and interaction matrix",
      "- ASCII wireframes (terminal-first)",
      "",
      "ASCII template example:",
      "```text",
      "+------------------------------------------------------+",
      "| Header: <title>                      [action] [user] |",
      "+----------------------+-------------------------------+",
      "| Sidebar/Nav          | Main Content                  |",
      "| - Item A             | - Primary panel               |",
      "| - Item B             | - Secondary panel             |",
      "+----------------------+-------------------------------+",
      "| Footer / status / helper text                         |",
      "+------------------------------------------------------+",
      "```",
      "",
    ] : []),
    "## Northstar Grill Contract",
    "- Source contract: northstar:planning-grill.",
    "- Ask exactly one question at a time; do not bundle the whole queue into a single user prompt.",
    "- Walk the design decision tree branch-by-branch until each dependency is resolved.",
    "- If a question can be answered by reading code or docs, inspect those sources instead of asking the user.",
    "- Do not proceed to implementation, spec rendering, or issue creation until the user approves the resolved direction.",
    "",
    "## Next Question",
    `${uniqueQuestions[0]?.prompt ?? "No unresolved questions."}`,
    "",
    "## Detected Gaps",
    ...(missing.length > 0 ? missing.map((name) => `- ${name}`) : ["- None."]),
  ].join("\n");

  return {
    mode: "grill",
    title,
    skillLineage: [...grillSkillLineage],
    contract: { ...grillContract },
    nextQuestion: uniqueQuestions[0] ?? undefined,
    questions: uniqueQuestions,
    missingSections: missing,
    markdown,
    metrics: {
      planning_grill_questions_generated: uniqueQuestions.length,
      planning_grill_missing_sections: missing.length,
      planning_grill_ui_questions_generated: uiRelated ? 4 : 0,
      secret_leaks_in_planning_output: 0,
    },
  };
}

export function generatePlanningSpec(input = {}) {
  const briefText = nonEmptyString(input.briefText, "briefText");
  const answersText = typeof input.answersText === "string" ? input.answersText.trim() : "";
  assertNoSecretShape(`${briefText}\n${answersText}`);
  const title = titleFromMarkdown(briefText, "Northstar Project");
  const objective = extractSection(briefText, "Objective") || firstParagraphAfterTitle(briefText) || `Deliver ${title}.`;
  const acceptance = extractSection(briefText, "Acceptance Criteria") || extractSection(answersText, "Acceptance Criteria") || "";
  const metrics = extractSection(briefText, "Quantitative Metrics") || extractSection(answersText, "Quantitative Metrics") || "";
  const tests = extractSection(briefText, "Required Tests") || extractSection(answersText, "Required Tests") || "";
  const decision = inferPrimaryDecision(answersText, objective);
  const nonGoals = inferNonGoals(answersText);
  const architecture = inferArchitectureSummary({ objective, answersText, briefText });
  const components = inferComponentList({ briefText, answersText });
  const dataFlow = inferDataFlow({ objective, answersText });
  const errorHandling = inferErrorHandling({ answersText });
  const testingStrategy = hasSpecified(tests) ? tests : "- Define required automated and browser checks.";
  const openQuestions = inferOpenQuestions(answersText);
  const uiRelated = isUiDesignTopic(`${briefText}\n${answersText}`);
  const asciiWireframes = extractAsciiWireframes(answersText);

  const markdown = [
    `# ${title} Design`,
    "",
    "## Goal",
    objective,
    "",
    "## Decision",
    decision,
    "",
    "## Non-Goals",
    nonGoals,
    "",
    "## Architecture",
    architecture,
    "",
    "## Components",
    components,
    "",
    "## Data Flow",
    dataFlow,
    "",
    "## Error Handling",
    errorHandling,
    "",
    "## Testing Strategy",
    testingStrategy,
    "",
    ...(uiRelated ? [
      "## UI Design",
      "### Screen Inventory",
      inferUiScreenInventory(answersText),
      "",
      "### Style System",
      inferUiStyleSystem(answersText),
      "",
      "### Interaction States",
      inferUiInteractionStates(answersText),
      "",
      "### ASCII Wireframes",
      asciiWireframes,
      "",
    ] : []),
    "## Acceptance Criteria",
    hasSpecified(acceptance) ? acceptance : "Not specified.",
    "",
    "## Quantitative Metrics",
    hasSpecified(metrics) ? metrics : "Not specified.",
    "",
    "## Required Tests",
    hasSpecified(tests) ? tests : "Not specified.",
    "",
    "## Open Questions",
    openQuestions,
    "",
    "## Source Inputs",
    `- Brief: ${input.briefPath ?? "inline brief"}`,
    `- Answers: ${input.answersPath ?? "inline answers"}`,
  ].join("\n");

  assertNoSecretShape(markdown);
  return {
    mode: "spec",
    title,
    skillLineage: [...specSkillLineage],
    contract: { ...prdContract },
    markdown,
    metrics: {
      planning_spec_generated: 1,
      planning_spec_contract_present: 1,
      planning_spec_acceptance_present: hasSpecified(acceptance) ? 1 : 0,
      planning_spec_required_tests_present: hasSpecified(tests) ? 1 : 0,
      planning_spec_ui_design_present: uiRelated ? 1 : 0,
      secret_leaks_in_planning_output: 0,
    },
  };
}

export function generateImplementationPlan(input = {}) {
  const specText = nonEmptyString(input.specText, "specText");
  assertNoSecretShape(specText);
  const title = titleFromMarkdown(specText, "Northstar Project").replace(/\s+Spec$/i, "");
  const acceptance = extractSection(specText, "Acceptance Criteria") || "";
  const metrics = extractSection(specText, "Quantitative Metrics") || "";
  const tests = extractSection(specText, "Required Tests") || "";
  ensureImplementationSpecSection("Acceptance Criteria", acceptance);
  ensureImplementationSpecSection("Quantitative Metrics", metrics);
  ensureImplementationSpecSection("Required Tests", tests);
  const safeTitle = title.replace(/\s+Implementation Plan$/i, "");

  const repoContext = buildRepoPlanningContext({
    repoFiles: normalizeRepoFiles(input.repoFiles),
    specText,
    title: safeTitle,
  });
  const featureName = deriveFeatureName(specText, safeTitle);
  const testCommands = extractCommandList(tests);
  const primaryTestCommand = testCommands[0] || "npm test";

  const task1Code = [
    `// ${repoContext.domainFile}`,
    `export function ${featureName.domainComparator}(left, right) {`,
    "  // 1) completed todos always last",
    "  if (left.completed !== right.completed) return left.completed ? 1 : -1;",
    "  // 2) todos without due date always last",
    "  const leftHasDue = Boolean(left.dueDate);",
    "  const rightHasDue = Boolean(right.dueDate);",
    "  if (leftHasDue !== rightHasDue) return leftHasDue ? -1 : 1;",
    "  // 3) due date ascending",
    "  if (left.dueDate && right.dueDate && left.dueDate !== right.dueDate) return left.dueDate < right.dueDate ? -1 : 1;",
    "  // 4) priority descending (high > normal > low)",
    `  const priorityRank = ${featureName.priorityRankLiteral};`,
    "  const priorityDelta = priorityRank[right.priority] - priorityRank[left.priority];",
    "  if (priorityDelta !== 0) return priorityDelta;",
    "  // 5) createdAt descending",
    "  return String(right.createdAt || \"\").localeCompare(String(left.createdAt || \"\"));",
    "}",
  ].join("\n");

  const task2Code = [
    `// ${repoContext.uiFile}`,
    `const [${featureName.sortState}, ${featureName.setSortState}] = useState(() => loadSortPreference());`,
    `const ${featureName.visibleList} = ${featureName.sortState}`,
    `  ? [...visibleTodos].sort(${featureName.domainComparator})`,
    "  : visibleTodos;",
    "",
    "useEffect(() => {",
    `  localStorage.setItem("${featureName.storageKey}", JSON.stringify(${featureName.sortState}));`,
    `}, [${featureName.sortState}]);`,
    "",
    "<button",
    "  type=\"button\"",
    `  aria-pressed={${featureName.sortState}}`,
    `  onClick={() => ${featureName.setSortState}((current) => !current)}`,
    ">",
    `  {${featureName.sortState} ? \"Sort on\" : \"Sort off\"}`,
    "</button>",
  ].join("\n");

  const task3Code = [
    `// ${repoContext.persistenceFile}`,
    "export function loadSortPreference() {",
    "  try {",
    `    const raw = localStorage.getItem("${featureName.storageKey}");`,
    "    return raw ? JSON.parse(raw) === true : false;",
    "  } catch {",
    "    return false;",
    "  }",
    "}",
  ].join("\n");

  const markdown = [
    `# ${safeTitle} Implementation Plan`,
    "",
    "> **Northstar planning contract:** This plan is a runtime-ready execution contract for Northstar operators and workers. It turns an approved spec into issue-sized implementation tasks, verification evidence, Project projection expectations, and release gates.",
    "",
    `**Goal:** Deliver ${safeTitle} from the approved design spec as independently verifiable Northstar work.`,
    "",
    "**Architecture:** Keep execution vertical-slice first. Write failing tests, implement minimal behavior, and verify with explicit commands before each commit boundary.",
    "",
    "**Tech Stack:** Northstar CLI, repository source files, repository tests, and runtime/browser verification evidence.",
    "",
    "---",
    "",
    `Source Spec: ${input.specPath ?? "inline spec"}`,
    input.repoRoot ? `Consumer Repo Root: ${input.repoRoot}` : "Consumer Repo Root: not provided",
    "",
    "## Northstar Planning Contract",
    "- Source contract: northstar:implementation-planning.",
    "- Each task must be small enough to become one GitHub issue or a clearly ordered dependency.",
    "- Each task includes exact file targets, concrete code snippets, and TDD run commands.",
    "- Downstream `plan-issues` consumes these task sections and preserves implementation details in issue bodies.",
    "",
    "## Runtime Workflow Map",
    "- Default domain: software_development.",
    "- Expected stage flow: intake -> implementation -> verification -> release -> completed.",
    "- Completion evidence: required test output, runtime/browser evidence when required, PR URL, merge SHA, and Project projection.",
    "",
    "## Issue Generation Guidance",
    "- Preserve task headings and `Depends-On` markers; issue generation uses them as dependency truth.",
    "- Keep each task independently verifiable with scoped tests.",
    "- Prefer modifying existing files found in the consumer repo before introducing new files.",
    "",
    `### Task 1: Build ${safeTitle} domain sorting contract`,
    "",
    "Objective:",
    `- Implement and test ${featureName.domainComparator} domain ordering rules before UI integration.`,
    "",
    "Scope:",
    "- Add comparator logic for completion state, due-date ordering, priority rank, and createdAt tie-break.",
    "",
    "Files:",
    `- Modify: \`${repoContext.domainFile}\``,
    `- Modify/Test: \`${repoContext.domainTestFile}\``,
    "",
    "Acceptance Criteria:",
    acceptance,
    "",
    "Quantitative Metrics:",
    metrics,
    "",
    "Required Tests:",
    tests,
    "",
    "TDD Steps:",
    `- [ ] Step 1 (RED): add failing test cases in \`${repoContext.domainTestFile}\` for completed-last, no-due-last, due-date asc, priority desc, and createdAt desc.`,
    `- [ ] Step 2 (RED): run \`${primaryTestCommand}\`; expect at least one failing assertion for ${featureName.domainComparator}.`,
    `- [ ] Step 3 (GREEN): implement minimal comparator in \`${repoContext.domainFile}\` using snippet below.`,
    `- [ ] Step 4 (GREEN): rerun \`${primaryTestCommand}\`; expect PASS for comparator cases.`,
    `- [ ] Step 5 (COMMIT): \`git add ${repoContext.domainFile} ${repoContext.domainTestFile} && git commit -m "feat: add ${featureName.domainComparator} contract"\`.`,
    "",
    "Code Snippets:",
    "```ts",
    task1Code,
    "```",
    "",
    `### Task 2: Integrate ${safeTitle} toggle in UI flow`,
    "",
    "Depends-On: Task 1",
    "",
    "Objective:",
    "- Wire comparator behavior into visible-list rendering with a persisted toggle state.",
    "",
    "Scope:",
    "- Add toolbar sort toggle, compute sorted visible list, and persist toggle state updates.",
    "",
    "Files:",
    `- Modify: \`${repoContext.uiFile}\``,
    `- Modify/Test: \`${repoContext.uiTestFile}\``,
    "",
    "Acceptance Criteria:",
    acceptance,
    "",
    "Quantitative Metrics:",
    metrics,
    "",
    "Required Tests:",
    tests,
    "",
    "TDD Steps:",
    `- [ ] Step 1 (RED): add UI tests in \`${repoContext.uiTestFile}\` for sort toggle on/off and visible-list-only sorting behavior.`,
    `- [ ] Step 2 (RED): run \`${primaryTestCommand}\`; expect UI behavior failures for missing toggle wiring.`,
    `- [ ] Step 3 (GREEN): implement state + render integration in \`${repoContext.uiFile}\` using snippet below.`,
    `- [ ] Step 4 (GREEN): rerun \`${primaryTestCommand}\`; expect new UI tests to pass.`,
    `- [ ] Step 5 (COMMIT): \`git add ${repoContext.uiFile} ${repoContext.uiTestFile} && git commit -m "feat: wire ${featureName.sortState} UI toggle"\`.`,
    "",
    "Code Snippets:",
    "```tsx",
    task2Code,
    "```",
    "",
    `### Task 3: Verify ${safeTitle} persistence and regression coverage`,
    "",
    "Depends-On: Task 2",
    "",
    "Objective:",
    "- Finalize persisted sort preference behavior and run full regression verification.",
    "",
    "Scope:",
    "- Ensure first-load default is off, persisted preference survives reload, and required tests remain green.",
    "",
    "Files:",
    `- Modify: \`${repoContext.persistenceFile}\``,
    `- Modify/Test: \`${repoContext.integrationTestFile}\``,
    "",
    "Acceptance Criteria:",
    "- Required tests pass and persistence behavior matches the spec.",
    "- Browser/runtime evidence is captured when required by the spec.",
    "",
    "Quantitative Metrics:",
    "- verification_evidence_recorded = 1",
    "",
    "Required Tests:",
    tests,
    "",
    "TDD Steps:",
    `- [ ] Step 1 (RED): add persistence regression tests in \`${repoContext.integrationTestFile}\` for first-load off and reload restore behavior.`,
    `- [ ] Step 2 (RED): run \`${primaryTestCommand}\`; expect persistence assertions to fail initially.`,
    `- [ ] Step 3 (GREEN): implement persistence helper in \`${repoContext.persistenceFile}\` and connect it to UI bootstrapping.`,
    `- [ ] Step 4 (GREEN): run full verification command(s): ${testCommands.map((command) => `\`${command}\``).join(", ")}.`,
    `- [ ] Step 5 (COMMIT): \`git add ${repoContext.persistenceFile} ${repoContext.integrationTestFile} && git commit -m "test: verify ${featureName.sortState} persistence"\`.`,
    "",
    "Code Snippets:",
    "```ts",
    task3Code,
    "```",
  ].join("\n");

  assertNoSecretShape(markdown);
  return {
    mode: "implementation-plan",
    title: safeTitle,
    skillLineage: [...implementationPlanSkillLineage],
    contract: { ...implementationPlanContract },
    markdown,
    metrics: {
      planning_implementation_tasks_generated: 3,
      planning_implementation_dependencies_generated: 2,
      planning_northstar_implementation_contract_present: 1,
      planning_implementation_file_targets_present: 1,
      planning_implementation_tdd_steps_present: 1,
      planning_implementation_code_snippets_present: 1,
      secret_leaks_in_planning_output: 0,
    },
  };
}

function isUiDesignTopic(text) {
  return /\b(ui|ux|interface|layout|wireframe|screen|view|page|dashboard|design system|responsive|mobile|desktop|visual)\b/i.test(String(text));
}

function inferPrimaryDecision(answersText, objective) {
  const firstLine = answersText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !isAnswerHeadingLine(line))
    .find((line) => !/^\d+[.)]/.test(line));

  if (!firstLine) {
    return `Use the smallest vertical slice that proves: ${objective}`;
  }

  const normalized = firstLine
    .replace(/^primary\s*decision\s*[:：]\s*/i, "")
    .replace(/^decision\s*[:：]\s*/i, "")
    .replace(/[.。]$/, "");

  return `Use ${normalized} as the primary implementation direction.`;
}

function inferArchitectureSummary({ objective, answersText, briefText }) {
  const hints = [
    isUiDesignTopic(`${briefText}\n${answersText}`) ? "UI layer with state-driven rendering" : "Domain-first functional modules",
    "Task-oriented implementation plan mapped to issue slices",
    "Verification-first workflow with required tests before release",
  ];
  return [
    `- Build around: ${objective}`,
    ...hints.map((hint) => `- ${hint}`),
  ].join("\n");
}

function inferComponentList({ briefText, answersText }) {
  const candidates = [
    "Input/command surface",
    "State and domain logic",
    "Persistence/integration adapters",
    "Verification and observability outputs",
  ];
  const uiCandidates = [
    "Screen shell and navigation",
    "Primary content region",
    "State-specific views (loading/empty/error/success)",
    "Interaction controls and feedback",
  ];
  const list = isUiDesignTopic(`${briefText}\n${answersText}`) ? uiCandidates : candidates;
  return list.map((item) => `- ${item}`).join("\n");
}

function inferDataFlow({ objective, answersText }) {
  return [
    `- Trigger user intent for: ${objective}`,
    "- Transform intent into validated state transitions",
    "- Render or emit outputs",
    "- Persist and verify through required tests/evidence",
    ...extractAnswerBulletsByKeyword(answersText, ["flow", "event", "state"]).map((line) => `- ${line}`),
  ].join("\n");
}

function inferErrorHandling({ answersText }) {
  const explicit = extractAnswerBulletsByKeyword(answersText, ["error", "fallback", "retry", "failure"]);
  if (explicit.length > 0) {
    return explicit.map((line) => `- ${line}`).join("\n");
  }
  return [
    "- Validate inputs before state mutation",
    "- Provide deterministic fallback behavior for invalid/empty states",
    "- Keep failures observable and testable",
  ].join("\n");
}

function inferOpenQuestions(answersText) {
  const lines = answersText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /\?$/.test(line) || /^open question[:：]/i.test(line));
  return lines.length > 0
    ? lines.map((line) => `- ${line.replace(/^open question[:：]\s*/i, "")}`).join("\n")
    : "- None.";
}

function extractAsciiWireframes(answersText) {
  const fence = answersText.match(/```(?:text|ascii)?\n([\s\S]*?)```/i)?.[1]?.trim();
  if (fence) {
    return ["```text", fence, "```"].join("\n");
  }

  const asciiLines = answersText
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => /[+|\-]{2,}|\[[^\]]+\]|\([^\)]+\)/.test(line));

  if (asciiLines.length > 0) {
    return ["```text", ...asciiLines, "```"].join("\n");
  }

  return [
    "```text",
    "+------------------------------+",
    "| Header / Navigation          |",
    "+---------------+--------------+",
    "| Sidebar       | Main Content |",
    "+---------------+--------------+",
    "| Footer / Status              |",
    "+------------------------------+",
    "```",
  ].join("\n");
}

function inferUiScreenInventory(answersText) {
  const lines = extractAnswerBulletsByKeyword(answersText, ["screen", "page", "view", "dashboard"]);
  return lines.length > 0
    ? lines.map((line) => `- ${line}`).join("\n")
    : "- Define primary screen, detail screen, and state-specific variants.";
}

function inferUiStyleSystem(answersText) {
  const lines = extractAnswerBulletsByKeyword(answersText, ["style", "typography", "spacing", "color", "density"]);
  return lines.length > 0
    ? lines.map((line) => `- ${line}`).join("\n")
    : "- Specify typography scale, spacing tokens, color roles, and interaction density.";
}

function inferUiInteractionStates(answersText) {
  const lines = extractAnswerBulletsByKeyword(answersText, ["loading", "empty", "error", "success", "focus", "keyboard", "hover", "motion"]);
  return lines.length > 0
    ? lines.map((line) => `- ${line}`).join("\n")
    : "- Cover loading, empty, error, success, and keyboard/focus interactions.";
}

function extractAnswerBulletsByKeyword(answersText, keywords) {
  return answersText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !isAnswerHeadingLine(line))
    .map((line) => line.replace(/^[-*\d.)\s]+/, "").trim())
    .filter((line) => line && keywords.some((keyword) => line.toLowerCase().includes(keyword)));
}

function isAnswerHeadingLine(line) {
  return /^#{1,6}\s+/.test(line)
    || /^planning\s+answers\b/i.test(line)
    || /^[A-Za-z][A-Za-z\s]+:\s*$/.test(line)
    || /^###\s+/.test(line)
    || /^##\s+/.test(line);
}

function buildRepoPlanningContext({ repoFiles, specText, title }) {
  const files = Array.isArray(repoFiles) ? repoFiles : [];
  const sourceFiles = files.filter((path) => !isTestLikePath(path) && isCodePath(path));
  const testFiles = files.filter((path) => isTestLikePath(path));
  const keywords = extractSearchKeywords(`${title}\n${specText}`);

  const pick = (candidates, fallback, preferredPatterns = []) => {
    if (!Array.isArray(candidates) || candidates.length === 0) {
      return fallback;
    }

    const scored = candidates
      .map((path) => ({ path, score: scorePath(path, keywords, preferredPatterns) }))
      .sort((left, right) => right.score - left.score || left.path.localeCompare(right.path));

    return scored[0]?.path ?? fallback;
  };

  const domainFile = pick(sourceFiles, "src/domain/feature-rules.ts", ["src/", "domain", "todo", "model"]);
  const uiFile = pick(sourceFiles, "src/main.tsx", ["src/main", "src/app", "component", "ui"]);
  const persistenceFile = pick(sourceFiles, domainFile, ["storage", "persist", "local", "state"]);

  const domainTestFile = pick(testFiles, "src/domain/feature-rules.test.ts", [stripExtension(domainFile), "domain", "model"]);
  const uiTestFile = pick(testFiles, domainTestFile, [stripExtension(uiFile), "ui", "render"]);
  const integrationTestFile = pick(testFiles, uiTestFile, ["integration", "main", stripExtension(persistenceFile)]);

  return {
    domainFile,
    uiFile,
    persistenceFile,
    domainTestFile,
    uiTestFile,
    integrationTestFile,
  };
}

function normalizeRepoFiles(value) {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .filter((item) => typeof item === "string" && item.trim() !== "")
    .map((item) => item.replaceAll("\\", "/").trim())
    .filter((item) => !item.startsWith("node_modules/") && !item.startsWith(".git/") && !item.startsWith(".northstar/"));
}

function deriveFeatureName(specText, safeTitle) {
  const tokens = extractSearchKeywords(`${safeTitle}\n${specText}`);
  const preferred = tokens.find((token) => !COMMON_KEYWORDS.has(token)) || "feature";
  const pascal = toPascalCase(preferred);
  const base = pascal || "Feature";
  const domainComparator = `compare${base}Items`;
  const sortState = `is${base}SortEnabled`;
  const setSortState = `set${sortState[0].toUpperCase()}${sortState.slice(1)}`;
  const visibleList = `${base[0].toLowerCase()}${base.slice(1)}VisibleTodos`;
  return {
    domainComparator,
    sortState,
    setSortState,
    visibleList,
    storageKey: `northstar.${slug(safeTitle) || "feature"}.sortEnabled`,
    priorityRankLiteral: "{ low: 0, normal: 1, high: 2 }",
  };
}

function extractCommandList(sectionText) {
  return sectionText
    .split(/\r?\n/)
    .map((line) => line.replace(/^[-*]\s*/, "").trim())
    .map((line) => line.replace(/^`|`$/g, "").trim())
    .filter(Boolean);
}

function extractSearchKeywords(value) {
  const matches = String(value).toLowerCase().match(/[a-z][a-z0-9-]{2,}/g) || [];
  return [...new Set(matches)].slice(0, 24);
}

function scorePath(path, keywords, preferredPatterns) {
  const lower = path.toLowerCase();
  let score = 0;

  for (const keyword of keywords) {
    if (lower.includes(keyword)) {
      score += 2;
    }
  }

  for (const pattern of preferredPatterns) {
    if (pattern && lower.includes(String(pattern).toLowerCase())) {
      score += 4;
    }
  }

  if (lower.startsWith("src/")) {
    score += 2;
  }

  if (isTestLikePath(lower)) {
    score += 1;
  }

  return score;
}

function isCodePath(path) {
  return /\.(?:[cm]?js|[cm]?ts|tsx|jsx|py|go|rs|rb|java|kt|swift)$/i.test(path);
}

function isTestLikePath(path) {
  return /(?:^|\/)(?:tests?|__tests__)\/|\.(?:test|spec)\.[^.]+$/i.test(path);
}

function stripExtension(path) {
  return path.replace(/\.[^.]+$/, "");
}

function toPascalCase(value) {
  return String(value)
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean)
    .map((part) => `${part[0].toUpperCase()}${part.slice(1).toLowerCase()}`)
    .join("");
}

const COMMON_KEYWORDS = new Set([
  "todo", "northstar", "feature", "implementation", "plan", "workflow", "task", "with", "from", "into", "visible", "list", "sort", "spec", "criteria", "tests",
]);

function ensureImplementationSpecSection(name, value) {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized) {
    throw newPlanningError("NORTHSTAR_PLANNING_SPEC_INCOMPLETE", `${name} is required before plan-implementation`);
  }

  const placeholders = [
    /acceptance criteria must be confirmed/i,
    /not specified\.?$/i,
    /^tbd\b/i,
    /^todo\b/i,
  ];

  if (placeholders.some((pattern) => pattern.test(normalized))) {
    throw newPlanningError("NORTHSTAR_PLANNING_SPEC_INCOMPLETE", `${name} is placeholder content; resolve with /northstar-grill or update spec`);
  }
}

function nonEmptyString(value, field) {
  if (typeof value === "string" && value.trim() !== "") {
    return value;
  }
  throw newPlanningError("NORTHSTAR_PLANNING_INPUT_INVALID", `${field} is required`);
}

function titleFromMarkdown(text, fallback) {
  return text.match(/^#\s+(.+?)\s*$/m)?.[1]?.trim() || fallback;
}

function firstParagraphAfterTitle(text) {
  return text
    .replace(/^#\s+.+?\s*$/m, "")
    .split(/\n\s*\n/)
    .map((part) => part.trim())
    .find((part) => part && !part.endsWith(":") && !part.startsWith("-")) ?? "";
}

function extractSection(text, name) {
  const lines = String(text).split(/\r?\n/);
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const headingRegex = new RegExp(`^##\\s+${escaped}\\s*$`, "i");
  const labelBlockRegex = new RegExp(`^${escaped}:\\s*$`, "i");
  const labelInlineRegex = new RegExp(`^${escaped}:\\s*(.+)$`, "i");

  let start = -1;
  let initial = "";

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index].trim();
    if (headingRegex.test(line) || labelBlockRegex.test(line)) {
      start = index + 1;
      break;
    }

    const inline = line.match(labelInlineRegex);
    if (inline) {
      start = index + 1;
      initial = inline[1]?.trim() ?? "";
      break;
    }
  }

  if (start === -1) {
    return "";
  }

  const buffer = [];
  if (initial) {
    buffer.push(initial);
  }

  for (let index = start; index < lines.length; index++) {
    const raw = lines[index];
    const trimmed = raw.trim();

    if (/^##\s+/.test(trimmed)) {
      break;
    }

    if (/^[A-Z][A-Za-z ]+:\s*$/.test(trimmed) && !labelBlockRegex.test(trimmed)) {
      break;
    }

    buffer.push(raw);
  }

  return buffer.join("\n").trim();
}

function inferNonGoals(answersText) {
  const nonGoalLines = answersText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^non-?goal/i.test(line));
  return nonGoalLines.length > 0 ? nonGoalLines.map((line) => `- ${line.replace(/^non-?goal:\s*/i, "")}`).join("\n") : "None.";
}

function inferUserStories({ title, objective, acceptance }) {
  const criteria = acceptance
    .split(/\r?\n/)
    .map((line) => line.replace(/^[-*]\s*/, "").trim())
    .filter(Boolean);
  const stories = criteria.length > 0 ? criteria : [objective];
  return stories
    .map((story, index) => `${index + 1}. As a Northstar operator, I want ${story.replace(/\.$/, "")}, so that ${title} can be verified from user-visible behavior.`)
    .join("\n");
}

function hasSpecified(value) {
  return Boolean(value && value.trim() && value.trim() !== "Not specified.");
}

function uniqueById(items) {
  const seen = new Set();
  return items.filter((item) => {
    if (seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
}

function slug(value) {
  return String(value).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function assertNoSecretShape(text) {
  if (/\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,})\b/.test(text)) {
    throw newPlanningError("NORTHSTAR_PLANNING_SECRET_LEAK_DETECTED");
  }
}

function newPlanningError(code, message = code) {
  const error = new Error(message);
  error.code = code;
  return error;
}
