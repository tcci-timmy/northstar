import assert from "node:assert/strict";
import test from "node:test";
import { validateWorkflow } from "../../src/types/workflow.ts";

const managedWorkflow = {
  id: "issue_to_pr_release",
  version: "3.0",
  domain: "software_development",
  required_host_capabilities: [
    "durable_session",
    "fork_child",
    "resume_session",
    "abort_run",
    "structured_decision",
    "parallel_children",
  ],
  agent_profiles: {
    scout: { model: "anthropic/claude-haiku", tools: ["read", "grep"], workspace_mode: "read_only" },
    implementer: { model: "anthropic/claude-sonnet", tools: ["read", "edit", "bash"], workspace_mode: "isolated_worktree" },
  },
  roles: {
    implementation_root: {
      run_mode: "managed_root",
      agent: "engineering_root",
      model: "anthropic/claude-sonnet",
      load_skills: [],
      decision_artifact: "root_decision",
      artifact: "implementation_result",
      timeout_seconds: 1800,
      delegation: {
        strategy: "root_planned",
        allowed_profiles: ["scout", "implementer"],
        max_tasks: 8,
        max_parallel: 4,
        max_depth: 1,
        max_correction_rounds: 3,
        required_outcomes: ["implementation_complete", "tests_passed", "root_assessment_passed"],
      },
      session_policy: { resume: "preferred", compact_before_replace: true },
    },
  },
  stages: {
    implementation: { lifecycle_state: "running", role: "implementation_root" },
  },
};

test("workflow v3 accepts a Pi-qualified managed root", () => {
  const workflow = validateWorkflow(managedWorkflow, {
    hostCapabilities: {
      run_modes: ["managed_root"],
      role_fields: ["agent", "model", "load_skills", "timeout_seconds", "decision_artifact", "delegation", "session_policy"],
      managed_capabilities: managedWorkflow.required_host_capabilities,
    },
  });
  assert.equal(workflow.roles.implementation_root.run_mode, "managed_root");
  assert.deepEqual(workflow.roles.implementation_root.delegation?.allowed_profiles, ["scout", "implementer"]);
});

test("workflow v3 rejects an unknown child profile", () => {
  const invalid = structuredClone(managedWorkflow);
  invalid.roles.implementation_root.delegation.allowed_profiles.push("unknown");
  assert.throws(() => validateWorkflow(invalid), /WORKFLOW_UNKNOWN_AGENT_PROFILE/);
});

test("workflow v3 rejects a host missing resume_session", () => {
  assert.throws(() => validateWorkflow(managedWorkflow, {
    hostCapabilities: {
      run_modes: ["managed_root"],
      role_fields: ["agent", "model", "load_skills", "timeout_seconds", "decision_artifact", "delegation", "session_policy"],
      managed_capabilities: ["durable_session", "fork_child", "abort_run", "structured_decision", "parallel_children"],
    },
  }), /WORKFLOW_UNSUPPORTED_HOST_CAPABILITY/);
});

test("workflow v2 rejects managed_root run mode", () => {
  const invalid = structuredClone(managedWorkflow);
  invalid.version = "2.0";
  assert.throws(() => validateWorkflow(invalid, {
    hostCapabilities: {
      run_modes: ["managed_root"],
      role_fields: ["agent", "model", "load_skills", "timeout_seconds", "decision_artifact", "delegation", "session_policy"],
      managed_capabilities: managedWorkflow.required_host_capabilities,
    },
  }), /WORKFLOW_INVALID_RUN_MODE/);
});

test("workflow v3 requires decision_artifact for managed_root", () => {
  const invalid = structuredClone(managedWorkflow);
  delete invalid.roles.implementation_root.decision_artifact;
  assert.throws(() => validateWorkflow(invalid), /WORKFLOW_FIELD_REQUIRED/);
});

test("workflow v3 requires delegation for managed_root", () => {
  const invalid = structuredClone(managedWorkflow);
  delete invalid.roles.implementation_root.delegation;
  assert.throws(() => validateWorkflow(invalid), /WORKFLOW_INVALID_DELEGATION_POLICY/);
});

test("workflow v3 rejects malformed delegation for managed_root", () => {
  const invalid = structuredClone(managedWorkflow);
  invalid.roles.implementation_root.delegation.max_depth = 2;
  assert.throws(() => validateWorkflow(invalid), /WORKFLOW_INVALID_DELEGATION_POLICY/);
});

test("workflow v3 requires session_policy for managed_root", () => {
  const invalid = structuredClone(managedWorkflow);
  delete invalid.roles.implementation_root.session_policy;
  assert.throws(() => validateWorkflow(invalid), /WORKFLOW_INVALID_SESSION_POLICY/);
});

test("workflow v3 rejects malformed session_policy for managed_root", () => {
  const invalid = structuredClone(managedWorkflow);
  invalid.roles.implementation_root.session_policy.resume = "required";
  assert.throws(() => validateWorkflow(invalid), /WORKFLOW_INVALID_SESSION_POLICY/);
});

test("workflow v3 rejects unknown required_host_capabilities entries", () => {
  const invalid = structuredClone(managedWorkflow);
  invalid.required_host_capabilities.push("unknown_capability");
  assert.throws(() => validateWorkflow(invalid), /WORKFLOW_FIELD_TYPE/);
});
