export const ISSUE_REQUIRED_ERROR = "NORTHSTAR_SKILL_ISSUE_REQUIRED";
export const CONFIG_REQUIRED_ERROR = "NORTHSTAR_SKILL_CONFIG_REQUIRED";
export const INVALID_WATCH_OPTION_ERROR = "NORTHSTAR_SKILL_INVALID_WATCH_OPTION";
export const UNKNOWN_INTENT_ERROR = "NORTHSTAR_SKILL_UNKNOWN_INTENT";

const issueIntents = Object.freeze(["intake", "start", "reconcile", "release", "inspect"]);
const skillIntents = Object.freeze(["setup", "plan issues", "run", "status", "recover"]);

export const supportedOperatorIntents = Object.freeze([...skillIntents, ...issueIntents, "watch"]);

const supportedOperatorIntentSet = new Set(supportedOperatorIntents);
const issueIntentSet = new Set(issueIntents);
const operatorCommandMetadata = { skill_operator_issue_commands_mapped: supportedOperatorIntents.length };

export function commandPlanForIntent(input = {}) {
  const intent = input.intent;
  if (typeof intent !== "string" || !supportedOperatorIntentSet.has(intent)) {
    throw newOperatorCommandError(UNKNOWN_INTENT_ERROR);
  }

  const configPath = normalizeConfigPath(input.configPath);
  const argv = argvForIntent(intent, configPath);

  if (issueIntentSet.has(intent)) {
    argv.push("--issue", normalizeIssue(input.issue));
  }

  if (intent === "watch") {
    if (input.maxCycles !== undefined) {
      argv.push("--max-cycles", normalizePositiveInteger(input.maxCycles, INVALID_WATCH_OPTION_ERROR));
    }

    if (input.logJson === true) {
      argv.push("--log-json");
    } else if (input.logJson !== undefined && input.logJson !== false) {
      throw newOperatorCommandError(INVALID_WATCH_OPTION_ERROR);
    }
  }

  return { argv, metadata: { ...operatorCommandMetadata } };
}

function argvForIntent(intent, configPath) {
  if (intent === "setup") {
    return ["node", "--run", "northstar", "--", "doctor", "--config", configPath];
  }

  if (intent === "plan issues") {
    return ["node", "--run", "northstar", "--", "plan-issues", "--config", configPath, "--dry-run"];
  }

  if (intent === "run") {
    return ["node", "--run", "northstar", "--", "watch", "--config", configPath];
  }

  if (intent === "status") {
    return ["node", "--run", "northstar", "--", "inspect", "--config", configPath, "--summary"];
  }

  if (intent === "recover") {
    return ["node", "--run", "northstar", "--", "repair-runtime", "--config", configPath];
  }

  return ["node", "--run", "northstar", "--", intent, "--config", configPath];
}

function normalizeConfigPath(configPath) {
  if (typeof configPath === "string" && configPath.trim() !== "") {
    return configPath;
  }

  throw newOperatorCommandError(CONFIG_REQUIRED_ERROR);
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
