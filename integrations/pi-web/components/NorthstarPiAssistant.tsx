"use client";

import type { NorthstarBoard, NorthstarWizardState } from "@/lib/northstar/types";

function lifecycleLabel(value: string): string {
  return value.replaceAll("_", " ");
}

export function NorthstarPiAssistant({
  board,
  wizard,
}: {
  board: NorthstarBoard;
  wizard: NorthstarWizardState;
}) {
  const cards = board.groups.flatMap((group) => group.cards);
  const activeCount = cards.filter((card) => ["claimed", "running", "verifying", "release_pending"].includes(card.lifecycle)).length;
  const blockedCount = cards.filter((card) => card.blocked || card.projectionFailure).length;
  const nextCard = cards.find((card) => card.nextRecommendedAction !== "inspect") ?? cards[0] ?? null;

  return (
    <div style={{ height: "100%", overflow: "auto", background: "var(--bg)", padding: 14 }}>
      <div style={{ display: "grid", gridTemplateColumns: "minmax(260px, 360px) minmax(0, 1fr)", gap: 14 }}>
        <section style={panelStyle}>
          <h2 style={{ margin: 0, color: "var(--text)", fontSize: 16, fontWeight: 700 }}>Pi Operator Context</h2>
          <dl style={{ margin: "12px 0 0", display: "grid", gridTemplateColumns: "100px minmax(0, 1fr)", gap: "8px 10px", fontSize: 12 }}>
            <dt style={termStyle}>Project</dt>
            <dd style={valueStyle}>{board.project.name}</dd>
            <dt style={termStyle}>Repo</dt>
            <dd style={valueStyle}>{board.project.repo}</dd>
            <dt style={termStyle}>Host</dt>
            <dd style={valueStyle}>{board.project.hostAdapter}</dd>
            <dt style={termStyle}>Phase</dt>
            <dd style={valueStyle}>{wizard.currentPhase}</dd>
            <dt style={termStyle}>Action</dt>
            <dd style={valueStyle}>{nextCard?.nextRecommendedAction ?? wizard.nextRecommendedAction ?? "inspect"}</dd>
            <dt style={termStyle}>Active</dt>
            <dd style={valueStyle}>{activeCount}</dd>
            <dt style={termStyle}>Blocked</dt>
            <dd style={valueStyle}>{blockedCount}</dd>
          </dl>
        </section>

        <section style={panelStyle}>
          <h3 style={headingStyle}>Prompt Context</h3>
          <pre style={preStyle}>{JSON.stringify({
            project: board.project.name,
            repo: board.project.repo,
            hostAdapter: board.project.hostAdapter,
            currentPhase: wizard.currentPhase,
            nextRecommendedAction: nextCard?.nextRecommendedAction ?? wizard.nextRecommendedAction,
            activeIssueCount: activeCount,
            blockedOrProjectionFailureCount: blockedCount,
            focusIssue: nextCard ? {
              issueId: nextCard.issueId,
              issueNumber: nextCard.issueNumber,
              title: nextCard.title,
              lifecycle: nextCard.lifecycle,
              stage: nextCard.currentStage,
              latestHostAdapter: nextCard.latestHostAdapter,
              dependencyCount: nextCard.dependencyCount,
              projectionFailure: nextCard.projectionFailure,
            } : null,
          }, null, 2)}</pre>
        </section>
      </div>

      <section style={{ ...panelStyle, marginTop: 14 }}>
        <h3 style={headingStyle}>Board Summary</h3>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 8 }}>
          {board.groups.map((group) => (
            <div key={group.lifecycle} style={summaryCellStyle}>
              <div style={{ color: "var(--text-muted)", fontSize: 11, textTransform: "uppercase" }}>{lifecycleLabel(group.lifecycle)}</div>
              <div style={{ marginTop: 4, color: "var(--text)", fontSize: 20, fontWeight: 700, fontVariantNumeric: "tabular-nums" }}>
                {group.cards.length}
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

const panelStyle: React.CSSProperties = {
  border: "1px solid var(--border)",
  borderRadius: 6,
  background: "var(--bg)",
  padding: 12,
  minWidth: 0,
};

const headingStyle: React.CSSProperties = {
  margin: "0 0 10px",
  color: "var(--text)",
  fontSize: 12,
  fontWeight: 700,
  textTransform: "uppercase",
  letterSpacing: 0,
};

const termStyle: React.CSSProperties = {
  color: "var(--text-muted)",
  margin: 0,
};

const valueStyle: React.CSSProperties = {
  color: "var(--text)",
  margin: 0,
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
};

const preStyle: React.CSSProperties = {
  margin: 0,
  maxHeight: 420,
  overflow: "auto",
  border: "1px solid var(--border)",
  borderRadius: 5,
  background: "var(--bg-panel)",
  color: "var(--text-muted)",
  padding: 10,
  fontSize: 11,
  lineHeight: 1.45,
  whiteSpace: "pre-wrap",
  wordBreak: "break-word",
};

const summaryCellStyle: React.CSSProperties = {
  border: "1px solid var(--border)",
  borderRadius: 5,
  padding: 10,
  minWidth: 0,
  background: "var(--bg-panel)",
};
