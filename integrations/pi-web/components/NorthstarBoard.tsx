"use client";

import type { NorthstarBoard as NorthstarBoardModel, NorthstarBoardCard } from "@/lib/northstar/types";

export type NorthstarIssueAction = "start" | "reconcile" | "release" | "retry-sync" | "inspect";

const allowedActions = new Set<string>(["start", "reconcile", "release", "retry-sync", "inspect"]);

function actionLabel(action: NorthstarIssueAction): string {
  if (action === "retry-sync") return "Retry";
  return action.charAt(0).toUpperCase() + action.slice(1);
}

function lifecycleLabel(value: string): string {
  return value.replaceAll("_", " ");
}

function issueLabel(card: NorthstarBoardCard): string {
  return card.issueNumber ? `#${card.issueNumber}` : card.issueId;
}

function cardAction(card: NorthstarBoardCard): NorthstarIssueAction | null {
  return allowedActions.has(card.nextRecommendedAction)
    ? (card.nextRecommendedAction as NorthstarIssueAction)
    : null;
}

function statusColor(card: NorthstarBoardCard): string {
  if (card.projectionFailure || card.blocked) return "#ef4444";
  if (card.lifecycle === "completed") return "#16a34a";
  if (card.lifecycle === "failed" || card.lifecycle === "quarantined") return "#d97706";
  return "var(--accent)";
}

export function NorthstarBoard({
  board,
  selectedIssueId,
  actionPending,
  onSelectIssue,
  onRunAction,
}: {
  board: NorthstarBoardModel;
  selectedIssueId: string | null;
  actionPending: string | null;
  onSelectIssue: (issueId: string) => void;
  onRunAction: (issueId: string, action: NorthstarIssueAction) => void;
}) {
  return (
    <div style={{ height: "100%", display: "flex", flexDirection: "column", minWidth: 0 }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 12,
          padding: "12px 14px",
          borderBottom: "1px solid var(--border)",
          background: "var(--bg)",
          flexShrink: 0,
          minWidth: 0,
        }}
      >
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 15, fontWeight: 650, color: "var(--text)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {board.project.name}
          </div>
          <div style={{ display: "flex", gap: 10, marginTop: 3, color: "var(--text-muted)", fontSize: 12, minWidth: 0 }}>
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{board.project.repo}</span>
            <span style={{ flexShrink: 0 }}>host: {board.project.hostAdapter}</span>
          </div>
        </div>
      </div>

      <div
        style={{
          flex: 1,
          overflow: "auto",
          padding: 12,
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
          alignItems: "start",
          gap: 12,
          background: "var(--bg-panel)",
        }}
      >
        {board.groups.map((group) => (
          <section
            key={group.lifecycle}
            style={{
              display: "flex",
              flexDirection: "column",
              minWidth: 0,
              border: "1px solid var(--border)",
              borderRadius: 6,
              background: "var(--bg)",
              maxHeight: "100%",
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                padding: "9px 10px",
                borderBottom: "1px solid var(--border)",
                minHeight: 36,
              }}
            >
              <span style={{ fontSize: 12, fontWeight: 700, color: "var(--text)", textTransform: "capitalize" }}>
                {lifecycleLabel(group.lifecycle)}
              </span>
              <span style={{ color: "var(--text-muted)", fontSize: 11, fontVariantNumeric: "tabular-nums" }}>
                {group.cards.length}
              </span>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 8, padding: 8, overflow: "auto" }}>
              {group.cards.length === 0 ? (
                <div style={{ color: "var(--text-dim)", fontSize: 12, padding: "8px 2px" }}>No issues</div>
              ) : group.cards.map((card) => {
                const action = cardAction(card);
                const pending = actionPending === card.issueId;
                const selected = selectedIssueId === card.issueId;
                return (
                  <article
                    key={card.issueId}
                    role="button"
                    tabIndex={0}
                    onClick={() => onSelectIssue(card.issueId)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        onSelectIssue(card.issueId);
                      }
                    }}
                    style={{
                      display: "block",
                      width: "100%",
                      textAlign: "left",
                      border: `1px solid ${selected ? "var(--accent)" : "var(--border)"}`,
                      borderRadius: 6,
                      background: selected ? "var(--bg-selected)" : "var(--bg)",
                      color: "var(--text)",
                      padding: 10,
                      cursor: "pointer",
                      minWidth: 0,
                      boxSizing: "border-box",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                      <span style={{ color: "var(--text-muted)", fontSize: 11, fontVariantNumeric: "tabular-nums", flexShrink: 0 }}>
                        {issueLabel(card)}
                      </span>
                      <span style={{ width: 7, height: 7, borderRadius: 999, background: statusColor(card), flexShrink: 0 }} />
                      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: 13, fontWeight: 600 }}>
                        {card.title}
                      </span>
                    </div>
                    <div style={{ display: "grid", gridTemplateColumns: "1fr auto", gap: 8, marginTop: 9, alignItems: "end" }}>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", minWidth: 0 }}>
                          <span style={pillStyle}>{card.currentStage ?? "no stage"}</span>
                          <span style={pillStyle}>host {card.latestHostAdapter ?? "none"}</span>
                          <span style={pillStyle}>deps {card.dependencyCount}</span>
                          {card.projectionFailure && <span style={{ ...pillStyle, color: "#ef4444", borderColor: "#ef4444" }}>projection</span>}
                          {card.blocked && <span style={{ ...pillStyle, color: "#ef4444", borderColor: "#ef4444" }}>blocked</span>}
                        </div>
                        <div style={{ marginTop: 7, color: "var(--text-muted)", fontSize: 12, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          next: {card.nextRecommendedAction}
                        </div>
                      </div>
                      {action && (
                        <button
                          type="button"
                          disabled={pending}
                          onClick={(event) => {
                            event.stopPropagation();
                            onRunAction(card.issueId, action);
                          }}
                          onKeyDown={(event) => event.stopPropagation()}
                          style={{
                            width: 68,
                            height: 28,
                            display: "inline-flex",
                            alignItems: "center",
                            justifyContent: "center",
                            border: "1px solid var(--border)",
                            borderRadius: 5,
                            background: pending ? "var(--bg-hover)" : "var(--bg-panel)",
                            color: pending ? "var(--text-muted)" : "var(--text)",
                            fontSize: 11,
                            fontWeight: 600,
                            whiteSpace: "nowrap",
                            flexShrink: 0,
                            cursor: pending ? "default" : "pointer",
                            fontVariantNumeric: "tabular-nums",
                          }}
                          title={action}
                        >
                          {pending ? "..." : actionLabel(action)}
                        </button>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}

const pillStyle: React.CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  maxWidth: "100%",
  height: 20,
  padding: "0 6px",
  border: "1px solid var(--border)",
  borderRadius: 4,
  color: "var(--text-muted)",
  fontSize: 11,
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
};
