export const northstarProjectFields = [
  {
    name: "Northstar Lifecycle",
    type: "single_select",
    options: ["ready", "running", "verifying", "verified", "release_pending", "completed", "failed", "quarantined"],
  },
  {
    name: "Northstar Stage",
    type: "single_select",
    options: ["intake", "implementation", "verification", "release", "recovery"],
  },
  {
    name: "Northstar Role",
    type: "single_select",
    options: ["issue_worker", "pr_verifier", "release_worker"],
  },
  {
    name: "Northstar Host",
    type: "single_select",
    options: ["codex", "opencode"],
  },
  {
    name: "Northstar PR",
    type: "text",
  },
  {
    name: "Northstar Branch",
    type: "text",
  },
  {
    name: "Northstar Dependency",
    type: "single_select",
    options: ["unblocked", "blocked", "cycle", "missing", "completed"],
  },
  {
    name: "Northstar Attention",
    type: "single_select",
    options: ["none", "needs_operator", "retrying", "failed", "quarantined"],
  },
  {
    name: "Northstar Last Update",
    type: "date",
  },
  {
    name: "Northstar Retry Count",
    type: "number",
  },
  {
    name: "Northstar Auto Release",
    type: "single_select",
    options: ["enabled", "disabled", "issue_override"],
  },
];

export const northstarProjectViews = [
  {
    name: "Northstar Board",
    layout: "board",
    groupBy: "Northstar Lifecycle",
  },
  {
    name: "Active Runs",
    layout: "table",
    filter: "Northstar Lifecycle:ready,running,verifying,verified,release_pending",
  },
  {
    name: "Needs Attention",
    layout: "table",
    filter: "Northstar Attention:needs_operator,retrying,failed,quarantined",
  },
  {
    name: "Release Queue",
    layout: "table",
    filter: "Northstar Lifecycle:verified,release_pending",
  },
  {
    name: "Completed",
    layout: "table",
    filter: "Northstar Lifecycle:completed",
    sortBy: "Northstar Last Update desc",
  },
  {
    name: "Dependencies",
    layout: "table",
    groupBy: "Northstar Dependency",
  },
];

export function projectSetupPlan({ mode, confirmed }) {
  const wantsMutation = mode === "existing" || mode === "create_new";

  return {
    mode,
    canMutate: wantsMutation && confirmed === true,
    skill_project_setup_requires_confirmation: 1,
    skill_project_fields_defined: northstarProjectFields.length,
    skill_project_views_defined: northstarProjectViews.length,
  };
}
