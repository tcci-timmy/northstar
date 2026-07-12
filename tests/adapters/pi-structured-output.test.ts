import assert from "node:assert/strict";
import { test } from "node:test";
import { Value } from "typebox/value";

import {
  createRootDecisionTool,
  createTaskResultTool,
} from "../../src/adapters/host/pi-structured-output.ts";
import type { RootDecision, TaskResult } from "../../src/types/managed-agent.ts";

const envelope = {
  schema_version: "1.0" as const,
  issue_number: 17,
  stage: "implementation",
  stage_session_id: "stage-17",
  observed_at: "2026-07-12T00:00:00.000Z",
};

const rootDecisions: RootDecision[] = [
  {
    ...envelope,
    artifact_kind: "root_decision",
    decision_id: "decision-delegate",
    decision_round: 1,
    kind: "delegate",
    tasks: [{
      task_id: "task-1",
      title: "Inspect package",
      objective: "Read package metadata",
      profile: "scout",
      required: true,
      depends_on: [],
      read_scope: ["package.json"],
      write_scope: [],
      timeout_seconds: 120,
      expected_result: "task_result",
    }],
  },
  {
    ...envelope,
    artifact_kind: "root_decision",
    decision_id: "decision-correct",
    decision_round: 2,
    kind: "correct",
    assessment_id: "assessment-1",
    actions: [{
      task_id: "task-1",
      target_run_id: "run-1",
      mode: "resume",
      reason: "Missing evidence",
      required_corrections: ["Add command output"],
      evidence_refs: ["artifact://task-1"],
    }],
  },
  {
    ...envelope,
    artifact_kind: "root_decision",
    decision_id: "decision-pass",
    decision_round: 3,
    kind: "pass",
    assessment: {
      assessment_id: "assessment-2",
      requirements: [{ id: "tests", status: "pass", evidence_refs: ["test://unit"] }],
      task_results_reviewed: ["task-1"],
      unresolved_defects: [],
      risk_summary: "Low residual risk",
      recommendation: "advance",
    },
    stage_artifact: {
      artifact_kind: "implementation_result",
      status: "succeeded",
      summary: "Implementation complete",
      evidence_refs: ["commit://abc"],
    },
  },
  {
    ...envelope,
    artifact_kind: "root_decision",
    decision_id: "decision-blocked",
    decision_round: 4,
    kind: "blocked",
    reason: "Credential unavailable",
    retryable: true,
    evidence_refs: ["error://credential"],
    recommended_operator_action: "Configure the credential",
  },
];

const taskResults: TaskResult[] = [
  "succeeded",
  "blocked",
  "failed_retryable",
  "failed_terminal",
].map((status) => ({
  ...envelope,
  artifact_kind: "task_result" as const,
  task_id: `task-${status}`,
  run_id: `run-${status}`,
  profile: "scout",
  status: status as TaskResult["status"],
  summary: `Task ${status}`,
  changed_files: ["package.json"],
  commands_run: [{ command: "npm test", status: "passed", evidence_ref: "test://unit" }],
  evidence_refs: ["artifact://task"],
}));

test("root decision tool exposes all variants as closed bounded schemas and terminates", async () => {
  for (const decision of rootDecisions) {
    let observed: RootDecision | undefined;
    const tool = createRootDecisionTool((value) => {
      observed = value;
    });

    assert.equal(Value.Check(tool.parameters, decision), true, decision.kind);
    assert.equal(Value.Check(tool.parameters, { ...decision, unexpected: true }), false, decision.kind);
    assertClosedObjects(tool.parameters);
    assertBoundedInputs(tool.parameters);

    const response = await tool.execute("call-1", decision, undefined, undefined, {} as never);
    assert.equal(observed, decision);
    assert.equal(response.details, decision);
    assert.equal(response.terminate, true);
  }
});

test("task result tool exposes all statuses as a closed bounded schema and terminates", async () => {
  for (const result of taskResults) {
    let observed: TaskResult | undefined;
    const tool = createTaskResultTool((value) => {
      observed = value;
    });

    assert.equal(Value.Check(tool.parameters, result), true, result.status);
    assert.equal(Value.Check(tool.parameters, { ...result, unexpected: true }), false, result.status);
    assertClosedObjects(tool.parameters);
    assertBoundedInputs(tool.parameters);

    const response = await tool.execute("call-1", result, undefined, undefined, {} as never);
    assert.equal(observed, result);
    assert.equal(response.details, result);
    assert.equal(response.terminate, true);
  }
});

function assertClosedObjects(schema: unknown): void {
  visitSchema(schema, (node) => {
    if (node.type === "object") assert.equal(node.additionalProperties, false);
  });
}

function assertBoundedInputs(schema: unknown): void {
  visitSchema(schema, (node) => {
    if (node.type === "string" && node.const === undefined) {
      assert.equal(typeof node.maxLength, "number");
    }
    if (node.type === "array") assert.equal(typeof node.maxItems, "number");
  });
}

function visitSchema(schema: unknown, visit: (node: Record<string, unknown>) => void): void {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) return;
  const node = schema as Record<string, unknown>;
  visit(node);
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) value.forEach((entry) => visitSchema(entry, visit));
    else visitSchema(value, visit);
  }
}
