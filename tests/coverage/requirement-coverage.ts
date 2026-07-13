import { access, readFile } from "node:fs/promises";
import { join } from "node:path";

export const expectedAcceptanceIds = Array.from({ length: 23 }, (_, index) => `AC-${String(index + 1).padStart(2, "0")}`);
export const expectedExceptionIds = Array.from({ length: 14 }, (_, index) => `EX-${String(index + 1).padStart(2, "0")}`);
export const expectedManagedAgentIds = Array.from({ length: 15 }, (_, index) => `MA-${String(index + 1).padStart(2, "0")}`);

export interface CoverageMatrixSpec {
  path: string;
  expectedIds: string[];
  kind?: "managed-agent";
}

export interface RequirementCoverageMetrics {
  requirement_coverage_total: number;
  requirement_coverage_mapped: number;
  requirement_coverage_percent: number;
  requirement_coverage_unmapped: number;
  requirement_coverage_matrix_files_checked: number;
}

export interface RequirementCoverageResult {
  metrics: RequirementCoverageMetrics;
  unmapped: string[];
  missingIds: string[];
  missingFiles: string[];
  rowProblems: string[];
}

const defaultMatrices: CoverageMatrixSpec[] = [
  {
    path: join("docs", "superpowers", "full-ac-coverage.md"),
    expectedIds: expectedAcceptanceIds,
  },
  {
    path: join("docs", "superpowers", "exception-e2e-coverage.md"),
    expectedIds: expectedExceptionIds,
  },
  {
    path: join("docs", "superpowers", "live-pi-managed-agent-loop-coverage.md"),
    expectedIds: expectedManagedAgentIds,
    kind: "managed-agent",
  },
];

const referenceMatrices = [
  join("docs", "superpowers", "runtime-core-coverage.md"),
  join("docs", "superpowers", "persistence-engine-coverage.md"),
  join("docs", "superpowers", "cli-adapters-coverage.md"),
  join("docs", "superpowers", "ac16-ac23-coverage.md"),
  join("docs", "superpowers", "daemon-e2e-coverage.md"),
  join("docs", "superpowers", "full-live-workflow-e2e-coverage.md"),
  join("docs", "superpowers", "live-e2e-coverage.md"),
  join("docs", "superpowers", "live-integrations-packaging-coverage.md"),
];

export async function analyzeRequirementCoverage(
  repoRoot: string,
  options: { matrices?: CoverageMatrixSpec[] } = {},
): Promise<RequirementCoverageResult> {
  const matrices = options.matrices ?? defaultMatrices;
  const missingFiles: string[] = [];
  const missingIds: string[] = [];
  const unmapped: string[] = [];
  const rowProblems: string[] = [];
  let mapped = 0;
  let total = 0;

  for (const reference of options.matrices ? [] : referenceMatrices) {
    try {
      await access(join(repoRoot, reference));
    } catch {
      missingFiles.push(reference);
    }
  }

  for (const matrix of matrices) {
    total += matrix.expectedIds.length;
    const absolutePath = join(repoRoot, matrix.path);
    let content = "";
    try {
      content = await readFile(absolutePath, "utf8");
    } catch {
      missingFiles.push(matrix.path);
      missingIds.push(...matrix.expectedIds);
      unmapped.push(...matrix.expectedIds);
      continue;
    }

    const rows = parseMarkdownRows(content);
    for (const expectedId of matrix.expectedIds) {
      const row = rows.find((candidate) => candidate.cells.some((cell) => cell.includes(expectedId)));
      if (!row) {
        missingIds.push(expectedId);
        unmapped.push(expectedId);
        continue;
      }
      const joined = row.cells.join(" ");
      const hasTestMapping = /`?tests\//.test(joined);
      const hasImplementationMapping = /`?(src\/|tests\/|docs\/|package\.json)/.test(joined);
      if (!hasTestMapping || !hasImplementationMapping) {
        rowProblems.push(`${expectedId}: missing ${hasTestMapping ? "implementation" : "test"} mapping`);
        unmapped.push(expectedId);
        continue;
      }
      if (matrix.kind === "managed-agent") {
        const evidenceProblem = managedAgentEvidenceProblem(joined, expectedId);
        if (evidenceProblem) {
          rowProblems.push(`${expectedId}: ${evidenceProblem}`);
          unmapped.push(expectedId);
          continue;
        }
      }
      mapped += 1;
    }
  }

  const unmappedCount = total - mapped;
  return {
    metrics: {
      requirement_coverage_total: total,
      requirement_coverage_mapped: mapped,
      requirement_coverage_percent: total === 0 ? 100 : Math.floor((mapped / total) * 100),
      requirement_coverage_unmapped: unmappedCount,
      requirement_coverage_matrix_files_checked: matrices.length + (options.matrices ? 0 : referenceMatrices.length),
    },
    unmapped,
    missingIds,
    missingFiles,
    rowProblems,
  };
}

function managedAgentEvidenceProblem(row: string, id: string): string | undefined {
  if (!/(?:NORTHSTAR_LIVE_[A-Z0-9_]+|https:\/\/github\.com\/tcci-timmy\/northstar-todo\/issues\/\d+)/.test(row)) {
    return "missing real GitHub issue URL or live issue variable";
  }
  if (!/(?:Pi session|session[_ ]ids?|SessionManager\.open)/i.test(row)) {
    return "missing persisted Pi session evidence";
  }
  if (!/(?:SQLite|issue_history|runtime evidence)/i.test(row)) {
    return "missing SQLite history evidence";
  }
  if (!/npm run test:e2e:full-live:pi-managed/.test(row)) {
    return "missing real E2E command";
  }
  if (["MA-01", "MA-02", "MA-03", "MA-05", "MA-06", "MA-07", "MA-08", "MA-09", "MA-11", "MA-13", "MA-14", "MA-15"].includes(id) && !/(?:PR URL|merge SHA|merge evidence)/i.test(row)) {
    return "completion criterion missing PR URL and merge SHA evidence";
  }
  if (["MA-04", "MA-10", "MA-12"].includes(id) && !/(?:quarantine|reason code|zero active descendants|raw-artifact leaks)/i.test(row)) {
    return "failure or safety criterion missing terminal evidence";
  }
  return undefined;
}

export function formatRequirementCoverageSummary(metrics: RequirementCoverageMetrics): string {
  return [
    `requirement_coverage_total=${metrics.requirement_coverage_total}`,
    `requirement_coverage_mapped=${metrics.requirement_coverage_mapped}`,
    `requirement_coverage_percent=${metrics.requirement_coverage_percent}`,
    `requirement_coverage_unmapped=${metrics.requirement_coverage_unmapped}`,
    `requirement_coverage_matrix_files_checked=${metrics.requirement_coverage_matrix_files_checked}`,
  ].join(" ");
}

interface MarkdownRow {
  cells: string[];
}

function parseMarkdownRows(content: string): MarkdownRow[] {
  return content
    .split(/\r?\n/)
    .filter((line) => line.trim().startsWith("|"))
    .filter((line) => !/^\|\s*:?-{3,}:?\s*\|/.test(line.trim()))
    .map((line) => ({
      cells: line
        .trim()
        .replace(/^\|/, "")
        .replace(/\|$/, "")
        .split("|")
        .map((cell) => cell.trim()),
    }))
    .filter((row) => row.cells.length >= 3);
}
