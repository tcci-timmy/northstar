import { projectSetupPlan } from "./project-viewer.mjs";

const defaultLabels = Object.freeze(["northstar:ready", "northstar:blocked", "northstar:quarantined"]);

export function setupPlan(input = {}) {
  const githubRepo = stringOr(input.githubRepo, "owner/repo");
  const gitRoot = stringOr(input.gitRoot, ".");
  const defaultBranch = stringOr(input.defaultBranch, "main");
  const projectMode = stringOr(input.projectMode, "none");
  const projectPlan = projectSetupPlan({ mode: projectMode, confirmed: input.confirmedProjectMutation });

  return {
    configDraft: renderConfigDraft({ githubRepo, defaultBranch }),
    labelPlan: {
      labels: [...defaultLabels],
      canMutate: input.confirmedLabelMutation === true,
      requiresConfirmation: true,
    },
    projectPlan,
    doctorCommands: [
      { description: "Check Northstar CLI availability", argv: ["node", "--run", "northstar", "--", "doctor"] },
      { description: "Validate generated config draft", argv: ["node", "--run", "northstar", "--", "doctor", "--config", `${gitRoot}/.northstar.yaml`] },
    ],
    canWriteConfig: input.confirmedConfigWrite === true,
    canMutateProject: projectPlan.canMutate,
    mutationFlags: {
      configRequiresConfirmation: true,
      labelsRequireConfirmation: true,
      projectRequiresConfirmation: true,
    },
    metrics: {
      skill_setup_creates_config: 1,
      skill_project_create_requires_confirmation: projectMode === "create_new" ? 1 : 0,
      skill_project_mutation_requires_confirmation: 1,
      skill_setup_doctor_commands_planned: 2,
    },
  };
}

export function statusSummary(input = {}) {
  const runtime = input.runtime ?? {};
  const github = input.github ?? {};
  const project = input.project ?? {};
  const markdown = [
    "## Runtime",
    `Active issues: ${numberOr(runtime.activeIssues, 0)}`,
    `Quarantined issues: ${numberOr(runtime.quarantinedIssues, 0)}`,
    `Stale locks: ${numberOr(runtime.staleLocks, 0)}`,
    "",
    "## GitHub",
    `Open ready issues: ${numberOr(github.openReadyIssues, 0)}`,
    `Open PRs: ${numberOr(github.prsOpen, 0)}`,
    "",
    "## Project",
    `Project status mismatches: ${numberOr(github.projectStatusMismatches, project.projectStatusMismatches, 0)}`,
    `Blocked items: ${numberOr(project.blockedItems, 0)}`,
    `Release evidence items: ${numberOr(project.releaseEvidenceItems, 0)}`,
  ].join("\n");

  return {
    markdown,
    metrics: {
      skill_status_reads_runtime_and_github: 1,
      skill_status_reads_project: 1,
    },
  };
}

export function recoverPlan(input = {}) {
  const confirmed = input.confirmed === true;
  const commands = [];
  const metrics = {};

  if (input.staleLock) {
    commands.push(recoveryCommand({
      kind: "stale_lock",
      description: `Recover stale watch lock at ${input.staleLock.path ?? "unknown path"}`,
      risk: "medium",
      confirmed,
    }));
    metrics.skill_recover_detects_stale_lock = 1;
  }

  if (input.mergeConflict) {
    commands.push(recoveryCommand({
      kind: "merge_conflict",
      description: `Recover merge conflict for issue #${input.mergeConflict.issue ?? "unknown"}`,
      risk: "high",
      confirmed,
    }));
  }

  if (input.failedOrQuarantined) {
    commands.push(recoveryCommand({
      kind: "failed_or_quarantined",
      description: `Recover ${input.failedOrQuarantined.state ?? "failed"} issue #${input.failedOrQuarantined.issue ?? "unknown"}`,
      risk: "medium",
      confirmed,
    }));
  }

  if (input.staleBranchPr) {
    commands.push(recoveryCommand({
      kind: "stale_branch_pr",
      description: `Recover stale branch or PR for issue #${input.staleBranchPr.issue ?? "unknown"}`,
      risk: "medium",
      confirmed,
    }));
  }

  if (input.projectionFailure) {
    commands.push(recoveryCommand({
      kind: "projection_failure",
      description: `Recover Project projection failure for issue #${input.projectionFailure.issue ?? "unknown"}`,
      risk: "medium",
      confirmed,
    }));
  }

  metrics.skill_recover_options_defined = commands.length;

  return {
    commands,
    canMutate: commands.some((command) => command.risk !== "low") ? confirmed : true,
    metrics,
  };
}

function renderConfigDraft({ githubRepo, defaultBranch }) {
  return [
    "schema_version: \"1\"",
    "project:",
    "  name: northstar-consumer",
    "  root: .",
    "runtime:",
    "  db_path: .northstar/runtime/northstar.sqlite",
    "  host_adapter: codex",
    "  development_capacity: 2",
    "  release_capacity: 1",
    "  heartbeat_interval_seconds: 30",
    "  lease_timeout_seconds: 300",
    "  child_timeout_seconds: 900",
    "  watch_lock_stale_seconds: 120",
    "  max_recovery_attempts: 2",
    "  auto_release: true",
    "  session_scope: stage_root",
    "workflow:",
    "  package: builtin",
    "  id: issue_to_pr_release",
    "  version: \"1\"",
    "github:",
    `  repo: ${githubRepo}`,
    "  intake:",
    "    enabled: true",
    "    label: northstar:ready",
    "  sync:",
    "    enabled: true",
    "    retry_backoff_seconds: [60, 300]",
    "  project:",
    "    enabled: false",
    "git:",
    `  base_branch: ${defaultBranch}`,
    "  worktrees_dir: .northstar/runtime/worktrees",
    "  sync_worktree_dir: .northstar/runtime/sync-worktrees/main",
    "cleanup:",
    "  completed_worktrees: archive",
    "  keep_last: 5",
    "  failed_or_quarantined: keep",
    "policy:",
    "  github_sync_blocks_lifecycle: false",
    "  quarantine_requires_operator: true",
    "",
  ].join("\n");
}

function recoveryCommand({ kind, description, risk, confirmed }) {
  return {
    kind,
    description,
    risk,
    canMutate: risk === "low" || confirmed === true,
    argv: ["node", "--run", "northstar", "--", "repair-runtime"],
  };
}

function stringOr(value, fallback) {
  return typeof value === "string" && value.trim() !== "" ? value : fallback;
}

function numberOr(...values) {
  for (const value of values) {
    if (typeof value === "number" && Number.isFinite(value)) {
      return value;
    }
  }
  return 0;
}
