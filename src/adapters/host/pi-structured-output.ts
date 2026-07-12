import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { RootDecision, TaskResult } from "../../types/managed-agent.ts";

const compactString = (maxLength: number) => Type.String({ minLength: 1, maxLength });
const stringArray = (maxItems: number, options: { minItems?: number } = {}) => Type.Array(
  compactString(5_000),
  { maxItems, ...options },
);
const evidenceRefs = () => stringArray(100, { minItems: 1 });

const envelopeProperties = {
  schema_version: Type.Literal("1.0"),
  issue_number: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
  stage: compactString(500),
  stage_session_id: compactString(500),
  observed_at: Type.String({ format: "date-time", minLength: 1, maxLength: 100 }),
};

const decisionProperties = {
  ...envelopeProperties,
  artifact_kind: Type.Literal("root_decision"),
  decision_id: compactString(500),
  decision_round: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
};

const delegatedTaskSchema = Type.Object({
  task_id: compactString(500),
  title: compactString(1_000),
  objective: compactString(5_000),
  profile: compactString(500),
  required: Type.Boolean(),
  depends_on: stringArray(100),
  read_scope: stringArray(100),
  write_scope: stringArray(100),
  timeout_seconds: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
  expected_result: Type.Literal("task_result"),
}, { additionalProperties: false });

const correctionActionSchema = Type.Object({
  task_id: compactString(500),
  target_run_id: compactString(500),
  mode: Type.Union([Type.Literal("resume"), Type.Literal("replace")]),
  reason: compactString(5_000),
  required_corrections: stringArray(100),
  evidence_refs: evidenceRefs(),
}, { additionalProperties: false });

const assessmentRequirementSchema = Type.Object({
  id: compactString(500),
  status: Type.Union([
    Type.Literal("pass"),
    Type.Literal("fail"),
    Type.Literal("blocked"),
    Type.Literal("not_run"),
  ]),
  evidence_refs: evidenceRefs(),
}, { additionalProperties: false });

const passAssessmentSchema = Type.Object({
  assessment_id: compactString(500),
  requirements: Type.Array(assessmentRequirementSchema, { minItems: 1, maxItems: 100 }),
  task_results_reviewed: stringArray(100),
  unresolved_defects: stringArray(100),
  risk_summary: compactString(5_000),
  recommendation: Type.Union([
    Type.Literal("advance"),
    Type.Literal("retry"),
    Type.Literal("return"),
    Type.Literal("block"),
    Type.Literal("fail"),
  ]),
}, { additionalProperties: false });

const passStageArtifactSchema = Type.Object({
  artifact_kind: compactString(500),
  status: compactString(500),
  summary: compactString(5_000),
  evidence_refs: evidenceRefs(),
  failure_owner: Type.Optional(compactString(500)),
}, { additionalProperties: false });

const rootDecisionSchema = Type.Union([
  Type.Object({
    ...decisionProperties,
    kind: Type.Literal("delegate"),
    tasks: Type.Array(delegatedTaskSchema, { minItems: 1, maxItems: 100 }),
  }, { additionalProperties: false }),
  Type.Object({
    ...decisionProperties,
    kind: Type.Literal("correct"),
    assessment_id: compactString(500),
    actions: Type.Array(correctionActionSchema, { minItems: 1, maxItems: 100 }),
  }, { additionalProperties: false }),
  Type.Object({
    ...decisionProperties,
    kind: Type.Literal("pass"),
    assessment: passAssessmentSchema,
    stage_artifact: passStageArtifactSchema,
  }, { additionalProperties: false }),
  Type.Object({
    ...decisionProperties,
    kind: Type.Literal("blocked"),
    reason: compactString(5_000),
    retryable: Type.Boolean(),
    evidence_refs: evidenceRefs(),
    recommended_operator_action: compactString(5_000),
  }, { additionalProperties: false }),
]);

const taskResultCommandSchema = Type.Object({
  command: compactString(5_000),
  status: Type.Union([
    Type.Literal("passed"),
    Type.Literal("failed"),
    Type.Literal("skipped"),
  ]),
  evidence_ref: Type.Optional(compactString(500)),
}, { additionalProperties: false });

const taskResultSchema = Type.Object({
  ...envelopeProperties,
  artifact_kind: Type.Literal("task_result"),
  task_id: compactString(500),
  run_id: compactString(500),
  profile: compactString(500),
  status: Type.Union([
    Type.Literal("succeeded"),
    Type.Literal("blocked"),
    Type.Literal("failed_retryable"),
    Type.Literal("failed_terminal"),
  ]),
  summary: compactString(5_000),
  changed_files: Type.Optional(stringArray(1_000)),
  commands_run: Type.Optional(Type.Array(taskResultCommandSchema, { maxItems: 100 })),
  evidence_refs: evidenceRefs(),
}, { additionalProperties: false });

export function createRootDecisionTool(onDecision: (decision: RootDecision) => void) {
  return defineTool({
    name: "northstar_stage_decision",
    label: "Northstar Stage Decision",
    description: "Submit the final structured decision for this root turn.",
    parameters: rootDecisionSchema,
    async execute(_id, params) {
      const decision = params as RootDecision;
      onDecision(decision);
      return {
        content: [{ type: "text", text: `Recorded ${decision.kind} decision` }],
        details: decision,
        terminate: true,
      };
    },
  });
}

export function createTaskResultTool(onResult: (result: TaskResult) => void) {
  return defineTool({
    name: "northstar_task_result",
    label: "Northstar Task Result",
    description: "Submit the final structured result for this child task.",
    parameters: taskResultSchema,
    async execute(_id, params) {
      const result = params as TaskResult;
      onResult(result);
      return {
        content: [{ type: "text", text: `Recorded ${result.status} task result` }],
        details: result,
        terminate: true,
      };
    },
  });
}
