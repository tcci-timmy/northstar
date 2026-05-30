export const ISSUE_REQUIRED_ERROR = "NORTHSTAR_SKILL_ISSUE_REQUIRED";
export const UNKNOWN_INTENT_ERROR = "NORTHSTAR_SKILL_UNKNOWN_INTENT";

const issueIntents = ["intake", "start", "reconcile", "release", "inspect"];

export const supportedOperatorIntents = [...issueIntents, "watch"];

export function commandPlanForIntent(input = {}) {
  const intent = String(input.intent ?? "");
  if (!supportedOperatorIntents.includes(intent)) {
    throw newOperatorCommandError(UNKNOWN_INTENT_ERROR);
  }

  const argv = ["node", "--run", "northstar", "--", intent, "--config", String(input.configPath ?? "")];

  if (issueIntents.includes(intent)) {
    argv.push("--issue", normalizeIssue(input.issue));
  }

  if (intent === "watch") {
    if (input.maxCycles !== undefined) {
      argv.push("--max-cycles", normalizePositiveInteger(input.maxCycles, ISSUE_REQUIRED_ERROR));
    }

    if (input.logJson === true) {
      argv.push("--log-json");
    }
  }

  return { argv };
}

function normalizeIssue(issue) {
  return normalizePositiveInteger(issue, ISSUE_REQUIRED_ERROR);
}

function normalizePositiveInteger(value, errorCode) {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) {
    return String(value);
  }

  if (typeof value === "string" && /^[1-9]\d*$/.test(value)) {
    return value;
  }

  throw newOperatorCommandError(errorCode);
}

function newOperatorCommandError(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}
