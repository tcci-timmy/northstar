import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadWorkflow, validateWorkflow, WorkflowValidationError } from "../../src/types/workflow.ts";

const testDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(testDir, "../..");
const invalidFixtureDir = join(repoRoot, "tests/fixtures/workflows/invalid");

const baseWorkflow = {
  id: "invalid_fixture",
  version: "1.0",
  roles: {
    worker: {
      run_mode: "background_child",
      agent: "build",
      load_skills: ["tdd"],
      artifact: "worker_result",
      timeout_seconds: 30,
      retry_policy: { max_attempts: 2, backoff_seconds: [5] },
    },
  },
  stages: {
    implementation: {
      lifecycle_state: "running",
      role: "worker",
      on_success: "completed",
      on_failed_retryable: "implementation",
      on_failed_terminal: "failed",
    },
  },
};

test("workflow validation errors expose stable code, path, and message", () => {
  assert.throws(
    () => validateWorkflow({ ...baseWorkflow, id: "" }),
    (error) => {
      assert.ok(error instanceof WorkflowValidationError);
      assert.equal(error.code, "WORKFLOW_FIELD_REQUIRED");
      assert.equal(error.path, "workflow.id");
      assert.match(error.message, /workflow\.id/);
      return true;
    },
  );
});

test("workflow validation rejects unknown lifecycle states with machine-readable code", () => {
  assert.throws(
    () => validateWorkflow({
      ...baseWorkflow,
      stages: {
        implementation: {
          ...baseWorkflow.stages.implementation,
          lifecycle_state: "shipping",
        },
      },
    }),
    (error) => {
      assert.ok(error instanceof WorkflowValidationError);
      assert.equal(error.code, "WORKFLOW_UNKNOWN_LIFECYCLE_STATE");
      assert.equal(error.path, "workflow.stages.implementation.lifecycle_state");
      return true;
    },
  );
});

test("workflow validation rejects missing stage transition targets", () => {
  assert.throws(
    () => validateWorkflow({
      ...baseWorkflow,
      stages: {
        implementation: {
          ...baseWorkflow.stages.implementation,
          on_success: "verification",
        },
      },
    }),
    (error) => {
      assert.ok(error instanceof WorkflowValidationError);
      assert.equal(error.code, "WORKFLOW_UNKNOWN_STAGE_TARGET");
      assert.equal(error.path, "workflow.stages.implementation.on_success");
      return true;
    },
  );
});

test("workflow validation rejects role artifacts without declared artifact schema", () => {
  assert.throws(
    () => validateWorkflow({
      ...baseWorkflow,
      roles: {
        worker: {
          ...baseWorkflow.roles.worker,
          artifact: "unknown_packet",
        },
      },
    }),
    (error) => {
      assert.ok(error instanceof WorkflowValidationError);
      assert.equal(error.code, "WORKFLOW_UNKNOWN_ARTIFACT_SCHEMA");
      assert.equal(error.path, "workflow.roles.worker.artifact");
      return true;
    },
  );
});

test("workflow validation rejects retry cycles without retry policy", () => {
  const { retry_policy: _retryPolicy, ...workerWithoutRetry } = baseWorkflow.roles.worker;
  assert.throws(
    () => validateWorkflow({
      ...baseWorkflow,
      roles: { worker: workerWithoutRetry },
    }),
    (error) => {
      assert.ok(error instanceof WorkflowValidationError);
      assert.equal(error.code, "WORKFLOW_RETRY_CYCLE_WITHOUT_POLICY");
      assert.equal(error.path, "workflow.stages.implementation.on_failed_retryable");
      return true;
    },
  );
});

test("invalid workflow fixtures fail with expected stable error codes", () => {
  const expectedCodes: Record<string, string> = {
    "missing-id.yaml": "WORKFLOW_FIELD_REQUIRED",
    "missing-version.yaml": "WORKFLOW_FIELD_REQUIRED",
    "empty-roles.yaml": "WORKFLOW_EMPTY_COLLECTION",
    "empty-stages.yaml": "WORKFLOW_EMPTY_COLLECTION",
    "missing-role.yaml": "WORKFLOW_UNKNOWN_ROLE",
    "missing-stage-target.yaml": "WORKFLOW_UNKNOWN_STAGE_TARGET",
    "unknown-lifecycle.yaml": "WORKFLOW_UNKNOWN_LIFECYCLE_STATE",
    "missing-artifact-schema.yaml": "WORKFLOW_UNKNOWN_ARTIFACT_SCHEMA",
    "retry-cycle-without-policy.yaml": "WORKFLOW_RETRY_CYCLE_WITHOUT_POLICY",
    "invalid-run-mode.yaml": "WORKFLOW_INVALID_RUN_MODE",
    "missing-stage-role.yaml": "WORKFLOW_FIELD_REQUIRED",
    "invalid-timeout.yaml": "WORKFLOW_FIELD_TYPE",
    "invalid-skills.yaml": "WORKFLOW_FIELD_TYPE",
    "invalid-retry-policy.yaml": "WORKFLOW_FIELD_TYPE",
    "unsupported-host-capability.yaml": "WORKFLOW_UNSUPPORTED_HOST_CAPABILITY",
  };

  const fixtureNames = readdirSync(invalidFixtureDir).filter((name) => name.endsWith(".yaml")).sort();
  assert.equal(fixtureNames.length, 15);

  for (const fixtureName of fixtureNames) {
    assert.throws(
      () => loadWorkflow(join(invalidFixtureDir, fixtureName), {
        hostCapabilities: {
          run_modes: ["background_child"],
          role_fields: ["agent", "load_skills", "timeout_seconds", "retry_policy"],
        },
      }),
      (error) => {
        assert.ok(error instanceof WorkflowValidationError, fixtureName);
        assert.equal(error.code, expectedCodes[fixtureName], fixtureName);
        return true;
      },
    );
  }
});
