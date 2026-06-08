import { normalizeRuntimePath } from "../adapters/platform/paths.ts";
import { loadConfig } from "../config/load-config.ts";
import type { RuntimeConfig } from "../config/schema.ts";
import { SqliteControlPlaneStore } from "../runtime/store.ts";
import type { NorthstarBoard, NorthstarIssueDetail, NorthstarProjectSummary, NorthstarRunEvent } from "./models.ts";
import { defaultNorthstarProjectCapabilities } from "./models.ts";
import { buildNorthstarBoard, buildNorthstarIssueDetail, runEventForHistory } from "./read-model.ts";

export type NorthstarBoardOnlyProjectSummary = NorthstarProjectSummary & {
  id: string;
};

export interface NorthstarBoardOnlyLocalApi {
  getProject(): NorthstarBoardOnlyProjectSummary;
  getBoard(): NorthstarBoard;
  getIssue(issueId: string): NorthstarIssueDetail;
  listIssueEvents(issueId: string): NorthstarRunEvent[];
}

export function createNorthstarBoardOnlyLocalApi(input: { configPath: string; now?: () => string }): NorthstarBoardOnlyLocalApi {
  const now = input.now ?? (() => new Date().toISOString());

  const readConfig = () => loadConfig(input.configPath);

  return {
    getProject() {
      return projectSummaryForConfig(readConfig(), input.configPath);
    },
    getBoard() {
      const config = readConfig();
      return readWithStore(config, (store) => {
        const issues = store.listIssues();
        return buildNorthstarBoard({
          project: projectSummaryForConfig(config, input.configPath),
          issues,
          historiesByIssueId: store.listHistoriesByIssueId(issues.map((issue) => issue.issue_id)),
          now: now(),
        });
      });
    },
    getIssue(issueId) {
      const config = readConfig();
      return readWithStore(config, (store) => {
        const snapshot = store.getIssue(issueId);
        const history = store.listHistory(issueId);
        return buildNorthstarIssueDetail({
          project: projectSummaryForConfig(config, input.configPath),
          snapshot,
          history,
          now: now(),
        });
      });
    },
    listIssueEvents(issueId) {
      const config = readConfig();
      return readWithStore(config, (store) => store.listHistory(issueId).map(runEventForHistory));
    },
  };
}

function projectSummaryForConfig(config: RuntimeConfig, configPath: string): NorthstarBoardOnlyProjectSummary {
  const projectId = config.github.project?.projectId ?? config.project.name;
  return {
    id: projectId,
    projectId,
    name: config.project.name,
    root: config.project.root,
    repo: config.github.repo,
    hostAdapter: config.runtime.hostAdapter,
    configPath,
    runtimeDbPath: normalizeRuntimePath(config.project.root, config.runtime.dbPath),
    capabilities: defaultNorthstarProjectCapabilities,
  };
}

function readWithStore<T>(config: RuntimeConfig, read: (store: SqliteControlPlaneStore) => T): T {
  const store = SqliteControlPlaneStore.open(normalizeRuntimePath(config.project.root, config.runtime.dbPath));
  try {
    return read(store);
  } finally {
    store.close();
  }
}
