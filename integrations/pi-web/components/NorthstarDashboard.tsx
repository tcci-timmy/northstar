"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  NorthstarBoard as NorthstarBoardModel,
  NorthstarIssueDetail as NorthstarIssueDetailModel,
  NorthstarProjectSummary,
  NorthstarWizardState,
} from "@/lib/northstar/types";
import { NorthstarBoard, type NorthstarIssueAction } from "./NorthstarBoard";
import { NorthstarIssueDetail } from "./NorthstarIssueDetail";
import { NorthstarPiAssistant } from "./NorthstarPiAssistant";
import { NorthstarWizard } from "./NorthstarWizard";

type DashboardView = "board" | "wizard" | "assistant";

const allowedActions = new Set<NorthstarIssueAction>(["start", "reconcile", "release", "retry-sync", "inspect"]);

function apiPath(path: string, configPath: string): string {
  return `${path}?config=${encodeURIComponent(configPath)}`;
}

async function readJson<T>(url: string): Promise<T> {
  const response = await fetch(url);
  const payload = (await response.json()) as T & { error?: string };
  if (!response.ok) {
    throw new Error(payload.error ?? `Northstar request failed with ${response.status}`);
  }
  return payload;
}

export function NorthstarDashboard({ configPath }: { configPath: string | null }) {
  const [view, setView] = useState<DashboardView>("board");
  const [projects, setProjects] = useState<NorthstarProjectSummary[]>([]);
  const [board, setBoard] = useState<NorthstarBoardModel | null>(null);
  const [wizard, setWizard] = useState<NorthstarWizardState | null>(null);
  const [selectedIssueId, setSelectedIssueId] = useState<string | null>(null);
  const [issueDetail, setIssueDetail] = useState<NorthstarIssueDetailModel | null>(null);
  const [loading, setLoading] = useState(false);
  const [issueLoading, setIssueLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionPending, setActionPending] = useState<string | null>(null);

  const project = projects[0] ?? board?.project ?? null;
  const cards = useMemo(() => board?.groups.flatMap((group) => group.cards) ?? [], [board]);

  const loadBoardAndWizard = useCallback(async (projectId: string, nextConfigPath: string) => {
    const [boardPayload, wizardPayload] = await Promise.all([
      readJson<{ board: NorthstarBoardModel }>(apiPath(`/api/northstar/projects/${encodeURIComponent(projectId)}`, nextConfigPath)),
      readJson<{ wizard: NorthstarWizardState }>(apiPath(`/api/northstar/projects/${encodeURIComponent(projectId)}/wizard`, nextConfigPath)),
    ]);
    setBoard(boardPayload.board);
    setWizard(wizardPayload.wizard);
  }, []);

  const refresh = useCallback(async () => {
    if (!configPath) {
      setError("Select a workspace with a .northstar.yaml config path before opening Northstar.");
      setProjects([]);
      setBoard(null);
      setWizard(null);
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const projectsPayload = await readJson<{ projects: NorthstarProjectSummary[] }>(apiPath("/api/northstar/projects", configPath));
      const firstProject = projectsPayload.projects[0] ?? null;
      setProjects(projectsPayload.projects);
      if (!firstProject) {
        setBoard(null);
        setWizard(null);
        setError("No Northstar projects returned for this config.");
        return;
      }
      await loadBoardAndWizard(firstProject.projectId, configPath);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBoard(null);
      setWizard(null);
    } finally {
      setLoading(false);
    }
  }, [configPath, loadBoardAndWizard]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const loadIssue = useCallback(async (issueId: string) => {
    if (!configPath || !project) return;
    setSelectedIssueId(issueId);
    setIssueLoading(true);
    setError(null);
    try {
      const payload = await readJson<{ issue: NorthstarIssueDetailModel }>(
        apiPath(`/api/northstar/projects/${encodeURIComponent(project.projectId)}/issues/${encodeURIComponent(issueId)}`, configPath),
      );
      setIssueDetail(payload.issue);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setIssueDetail(null);
    } finally {
      setIssueLoading(false);
    }
  }, [configPath, project]);

  const runIssueAction = useCallback(async (issueId: string, action: NorthstarIssueAction) => {
    if (!configPath || !project || !allowedActions.has(action)) return;
    if (action === "release" && !window.confirm("Release this Northstar issue? This may merge or finalize release state.")) {
      return;
    }

    setActionPending(issueId);
    setError(null);
    try {
      const body = action === "release" ? { action, confirmed: true } : { action };
      const response = await fetch(
        apiPath(`/api/northstar/projects/${encodeURIComponent(project.projectId)}/issues/${encodeURIComponent(issueId)}/actions`, configPath),
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
      );
      const payload = (await response.json()) as { updatedIssue?: NorthstarIssueDetailModel; error?: string };
      if (!response.ok) {
        throw new Error(payload.error ?? `Northstar action failed with ${response.status}`);
      }
      if (payload.updatedIssue) {
        setIssueDetail(payload.updatedIssue);
      }
      await loadBoardAndWizard(project.projectId, configPath);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setActionPending(null);
    }
  }, [configPath, project, loadBoardAndWizard]);

  return (
    <div style={{ height: "100%", display: "flex", flexDirection: "column", minWidth: 0, background: "var(--bg)" }}>
      <div
        style={{
          height: 42,
          flexShrink: 0,
          display: "flex",
          alignItems: "center",
          gap: 8,
          padding: "0 12px",
          borderBottom: "1px solid var(--border)",
          background: "var(--bg-panel)",
          minWidth: 0,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0, flex: 1 }}>
          <strong style={{ color: "var(--text)", fontSize: 13, whiteSpace: "nowrap" }}>Northstar</strong>
          <span style={{ color: "var(--text-muted)", fontSize: 12, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {project ? `${project.name} · ${project.repo}` : configPath ?? "No config"}
          </span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
          {(["board", "wizard", "assistant"] as DashboardView[]).map((item) => (
            <button
              key={item}
              type="button"
              onClick={() => setView(item)}
              style={{
                height: 28,
                padding: "0 10px",
                border: "1px solid var(--border)",
                borderRadius: 5,
                background: view === item ? "var(--bg-selected)" : "var(--bg)",
                color: view === item ? "var(--text)" : "var(--text-muted)",
                cursor: "pointer",
                fontSize: 12,
                textTransform: item === "assistant" ? "none" : "capitalize",
              }}
            >
              {item === "assistant" ? "Pi" : item}
            </button>
          ))}
          <button
            type="button"
            onClick={() => void refresh()}
            disabled={loading}
            style={{
              height: 28,
              padding: "0 10px",
              border: "1px solid var(--border)",
              borderRadius: 5,
              background: "var(--bg)",
              color: "var(--text)",
              cursor: loading ? "default" : "pointer",
              fontSize: 12,
              opacity: loading ? 0.6 : 1,
            }}
          >
            Refresh
          </button>
        </div>
      </div>

      {error && (
        <div style={{ flexShrink: 0, padding: "8px 12px", borderBottom: "1px solid var(--border)", color: "#ef4444", background: "var(--bg)", fontSize: 12 }}>
          {error}
        </div>
      )}

      <div style={{ flex: 1, position: "relative", overflow: "hidden", minWidth: 0 }}>
        {loading && !board ? (
          <div style={{ height: "100%", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--text-muted)", fontSize: 13 }}>
            Loading Northstar...
          </div>
        ) : board && wizard && project ? (
          <>
            {view === "board" && (
              <NorthstarBoard
                board={board}
                selectedIssueId={selectedIssueId}
                actionPending={actionPending}
                onSelectIssue={(issueId) => void loadIssue(issueId)}
                onRunAction={(issueId, action) => void runIssueAction(issueId, action)}
              />
            )}
            {view === "wizard" && (
              <NorthstarWizard
                projectId={project.projectId}
                configPath={configPath ?? ""}
                wizard={wizard}
                cards={cards}
                onWizardChange={setWizard}
                onRunIssueAction={runIssueAction}
              />
            )}
            {view === "assistant" && <NorthstarPiAssistant board={board} wizard={wizard} />}
            {view === "board" && selectedIssueId && (
              <NorthstarIssueDetail
                issue={issueDetail}
                loading={issueLoading}
                actionPending={actionPending === selectedIssueId}
                onClose={() => {
                  setSelectedIssueId(null);
                  setIssueDetail(null);
                }}
                onRunAction={(issueId, action) => void runIssueAction(issueId, action)}
              />
            )}
          </>
        ) : (
          <div style={{ height: "100%", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--text-muted)", fontSize: 13 }}>
            No Northstar board loaded.
          </div>
        )}
      </div>
    </div>
  );
}
