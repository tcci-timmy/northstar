# Task 1 Report: Restore a Green Baseline Without Weakening Token Detection

## Scope

- Task brief: `/Users/timmy/apps/northstar-managed-loop/.superpowers/sdd/task-1-brief.md`
- Branch: `codex/pi-managed-engineering-loop`
- Files changed:
  - `skills/northstar/scripts/lib/spec-plan-intake.mjs`
  - `tests/skills/northstar-spec-plan-intake.test.ts`

## TDD Record

### 1. Added regression test first

Added:

```ts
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
```

### 2. RED: focused test before production edit

Command:

```bash
node --disable-warning=ExperimentalWarning tests/skills/northstar-spec-plan-intake.test.ts
```

Output:

```text
✔ northstar spec plan intake generates dry-run issue drafts from detailed plan tasks (7.039789ms)
✔ northstar spec plan intake rejects tasks without Files/TDD/Code sections (0.873283ms)
✔ northstar spec plan intake rejects missing non-create file targets when repo files are provided (0.697895ms)
✔ northstar spec plan intake keeps spec fallback sections for acceptance and metrics (1.386755ms)
✔ northstar spec plan intake marks missing substantive acceptance and metrics as not specified (0.552936ms)
✔ northstar spec plan intake emits dependency markers using generated issue order for non-contiguous task numbers (1.490128ms)
✔ northstar spec plan intake requires explicit confirmation before apply mode can mutate (0.727292ms)
✔ northstar spec plan intake detects dependency cycles (0.572044ms)
✔ northstar spec plan intake rejects secret-shaped values (0.410004ms)
✖ northstar spec plan intake accepts long non-secret prose (0.583483ms)
ℹ tests 10
ℹ suites 0
ℹ pass 9
ℹ fail 1
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 25.039085

✖ failing tests:

test at tests/skills/northstar-spec-plan-intake.test.ts:429:1
✖ northstar spec plan intake accepts long non-secret prose (0.583483ms)
  Error: NORTHSTAR_SPEC_PLAN_SECRET_LEAK_DETECTED
      at throwSpecPlanError (file:///Users/timmy/apps/northstar-managed-loop/skills/northstar/scripts/lib/spec-plan-intake.mjs:443:17)
      at assertNoSecretShape (file:///Users/timmy/apps/northstar-managed-loop/skills/northstar/scripts/lib/spec-plan-intake.mjs:438:5)
      at generateIssueDraftsFromSpecPlan (file:///Users/timmy/apps/northstar-managed-loop/skills/northstar/scripts/lib/spec-plan-intake.mjs:41:3)
      at TestContext.<anonymous> (file:///Users/timmy/apps/northstar-managed-loop/tests/skills/northstar-spec-plan-intake.test.ts:432:18)
      at async Test.run (node:internal/test_runner/test:1389:7)
      at async Test.processPendingSubtests (node:internal/test_runner/test:960:7) {
    code: 'NORTHSTAR_SPEC_PLAN_SECRET_LEAK_DETECTED'
  }
```

### 3. Production change

Removed the unscoped base64-like detector and preserved the explicit GitHub/OpenAI token patterns:

```js
const secretPatterns = Object.freeze([
  /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  /\bsk-[A-Za-z0-9_-]{20,}\b/,
]);
```

## GREEN Verification

### Focused spec-plan test

Command:

```bash
node --disable-warning=ExperimentalWarning tests/skills/northstar-spec-plan-intake.test.ts
```

Output:

```text
✔ northstar spec plan intake generates dry-run issue drafts from detailed plan tasks (8.362173ms)
✔ northstar spec plan intake rejects tasks without Files/TDD/Code sections (1.007073ms)
✔ northstar spec plan intake rejects missing non-create file targets when repo files are provided (0.813291ms)
✔ northstar spec plan intake keeps spec fallback sections for acceptance and metrics (2.114534ms)
✔ northstar spec plan intake marks missing substantive acceptance and metrics as not specified (0.913014ms)
✔ northstar spec plan intake emits dependency markers using generated issue order for non-contiguous task numbers (2.143586ms)
✔ northstar spec plan intake requires explicit confirmation before apply mode can mutate (1.10427ms)
✔ northstar spec plan intake detects dependency cycles (0.878743ms)
✔ northstar spec plan intake rejects secret-shaped values (0.757889ms)
✔ northstar spec plan intake accepts long non-secret prose (0.89847ms)
ℹ tests 10
ℹ suites 0
ℹ pass 10
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 31.30169
```

### CLI planning suite

Command:

```bash
node --disable-warning=ExperimentalWarning tests/cli/cli.test.ts
```

Output:

```text
✔ all required CLI commands load config and build engine commands (11.025451ms)
✔ repair-runtime accepts project-root override without arbitrary env reads (0.72398ms)
✔ project-root override is carried as bootstrap metadata without mutating argv (1.411303ms)
✔ runNorthstarCli rejects unknown commands (0.593686ms)
✔ northstar help lists command surface (0.415879ms)
✔ executable entrypoint prints help without loading project config (0.415665ms)
✔ executable entrypoint supports alternate help and version aliases (0.670294ms)
✔ executable entrypoint prints engine command JSON and reports unknown commands (0.66409ms)
✔ watch command is part of the CLI surface (0.222352ms)
✔ planning commands are part of the CLI surface (0.356934ms)
✔ plan-issues apply rewrites dependency placeholders to created GitHub issue numbers (1338.671523ms)
✔ planning commands read inputs and produce connected artifacts (56.829764ms)
✔ watch help documents daemon e2e safe bounded flags (0.223503ms)
✔ manual command help prints without loading project config (0.216676ms)
✔ watch command parses bounded daemon options (0.127314ms)
✔ parseWatchOptions returns bounded daemon options (0.423079ms)
✔ parseWatchOptions returns defaults and rejects invalid numeric bounds (0.493367ms)
ℹ tests 17
ℹ suites 0
ℹ pass 17
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 1422.202523
```

### Full repository baseline

Command:

```bash
npm test
```

Output summary:

```text
> @northstar/runtime@0.1.0 test
> tsx tests/index.test.ts

...
ℹ tests 692
ℹ suites 0
ℹ pass 692
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 13786.137568
```

## Self-Review

- The fix is minimal and scoped exactly to the detector list in `spec-plan-intake.mjs`.
- Explicit GitHub token detection remains covered by the pre-existing `ghp_...` rejection test.
- Explicit OpenAI token detection remains covered by the retained `sk-...` pattern in production code.
- The new regression proves that long alphanumeric prose no longer trips the detector.
- No mocks or substituted acceptance evidence were used; all verification ran against the real tests requested in the brief.
- Unrelated worktree state was preserved; `package-lock.json` was left untouched and excluded from commit scope.

## Commit

Planned commit command:

```bash
git add skills/northstar/scripts/lib/spec-plan-intake.mjs tests/skills/northstar-spec-plan-intake.test.ts
git commit -m "fix(planning): avoid non-secret plan false positives"
```

## Review Fix: Explicit OpenAI Token Coverage

- Review finding: the test file proved `ghp_...` rejection but did not explicitly prove `sk-...` rejection after the base64 false-positive fix.
- Change made: added `northstar spec plan intake rejects OpenAI-style secret-shaped values` to `tests/skills/northstar-spec-plan-intake.test.ts`.
- Expected behavior note: because this documents already-existing detector behavior, the new test was expected to pass immediately after being added.

### Focused spec-plan test after review fix

Command:

```bash
node --disable-warning=ExperimentalWarning tests/skills/northstar-spec-plan-intake.test.ts
```

Output:

```text
✔ northstar spec plan intake generates dry-run issue drafts from detailed plan tasks (6.291203ms)
✔ northstar spec plan intake rejects tasks without Files/TDD/Code sections (0.812303ms)
✔ northstar spec plan intake rejects missing non-create file targets when repo files are provided (0.63655ms)
✔ northstar spec plan intake keeps spec fallback sections for acceptance and metrics (1.546835ms)
✔ northstar spec plan intake marks missing substantive acceptance and metrics as not specified (0.587955ms)
✔ northstar spec plan intake emits dependency markers using generated issue order for non-contiguous task numbers (1.489216ms)
✔ northstar spec plan intake requires explicit confirmation before apply mode can mutate (0.698234ms)
✔ northstar spec plan intake detects dependency cycles (0.590838ms)
✔ northstar spec plan intake rejects secret-shaped values (0.445702ms)
✔ northstar spec plan intake rejects OpenAI-style secret-shaped values (0.488802ms)
✔ northstar spec plan intake accepts long non-secret prose (0.560401ms)
ℹ tests 11
ℹ suites 0
ℹ pass 11
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 25.735073
```

### CLI planning suite after review fix

Command:

```bash
node --disable-warning=ExperimentalWarning tests/cli/cli.test.ts
```

Output:

```text
✔ all required CLI commands load config and build engine commands (9.49388ms)
✔ repair-runtime accepts project-root override without arbitrary env reads (0.551802ms)
✔ project-root override is carried as bootstrap metadata without mutating argv (1.311899ms)
✔ runNorthstarCli rejects unknown commands (0.58676ms)
✔ northstar help lists command surface (0.417288ms)
✔ executable entrypoint prints help without loading project config (0.41275ms)
✔ executable entrypoint supports alternate help and version aliases (0.66832ms)
✔ executable entrypoint prints engine command JSON and reports unknown commands (0.675431ms)
✔ watch command is part of the CLI surface (0.216783ms)
✔ planning commands are part of the CLI surface (0.379917ms)
✔ plan-issues apply rewrites dependency placeholders to created GitHub issue numbers (1142.826994ms)
✔ planning commands read inputs and produce connected artifacts (57.91461ms)
✔ watch help documents daemon e2e safe bounded flags (0.328609ms)
✔ manual command help prints without loading project config (0.242513ms)
✔ watch command parses bounded daemon options (0.286478ms)
✔ parseWatchOptions returns bounded daemon options (0.523819ms)
✔ parseWatchOptions returns defaults and rejects invalid numeric bounds (0.797512ms)
ℹ tests 17
ℹ suites 0
ℹ pass 17
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 1226.54162
```

### Full repository baseline after review fix

Command:

```bash
npm test
```

Output summary:

```text
> @northstar/runtime@0.1.0 test
> tsx tests/index.test.ts

...
ℹ tests 693
ℹ suites 0
ℹ pass 693
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 13668.101842
```
