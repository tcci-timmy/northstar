"use client";

import type { JsonObject, JsonValue, NorthstarIssueDetail as NorthstarIssueDetailModel } from "@/lib/northstar/types";
import { NorthstarTimeline } from "./NorthstarTimeline";
import type { NorthstarIssueAction } from "./NorthstarBoard";

function jsonPreview(value: JsonValue | JsonObject): string {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function metadataLine(parts: Array<string | null | undefined>): string {
  return parts.filter(Boolean).join(" · ");
}

export function NorthstarIssueDetail({
  issue,
  loading,
  actionPending,
  onClose,
  onRunAction,
}: {
  issue: NorthstarIssueDetailModel | null;
  loading: boolean;
  actionPending: boolean;
  onClose: () => void;
  onRunAction: (issueId: string, action: NorthstarIssueAction) => void;
}) {
  const issueId = typeof issue?.snapshot.issue_id === "string" ? issue.snapshot.issue_id : null;
  const lifecycle = typeof issue?.snapshot.lifecycle_state === "string" ? issue.snapshot.lifecycle_state : null;

  return (
    <div
      style={{
        position: "absolute",
        inset: 0,
        zIndex: 20,
        display: "flex",
        justifyContent: "flex-end",
        background: "rgba(0,0,0,0.18)",
      }}
      onClick={onClose}
    >
      <aside
        style={{
          width: "min(720px, 100%)",
          height: "100%",
          background: "var(--bg)",
          borderLeft: "1px solid var(--border)",
          boxShadow: "-12px 0 32px rgba(0,0,0,0.18)",
          display: "flex",
          flexDirection: "column",
          minWidth: 0,
        }}
        onClick={(event) => event.stopPropagation()}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 10,
            minHeight: 44,
            padding: "0 12px",
            borderBottom: "1px solid var(--border)",
            background: "var(--bg-panel)",
            flexShrink: 0,
            minWidth: 0,
          }}
        >
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ color: "var(--text)", fontWeight: 650, fontSize: 14, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {issue?.title ?? (loading ? "Loading issue" : "Issue detail")}
            </div>
            <div style={{ color: "var(--text-muted)", fontSize: 11, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {metadataLine([issueId, lifecycle]) || "Runtime detail"}
            </div>
          </div>
          {issueId && (
            <button
              type="button"
              disabled={actionPending}
              onClick={() => onRunAction(issueId, "inspect")}
              style={buttonStyle}
            >
              Inspect
            </button>
          )}
          <button type="button" onClick={onClose} title="Close" style={iconButtonStyle}>
            <svg width="14" height="14" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
              <line x1="2" y1="2" x2="8" y2="8" />
              <line x1="8" y1="2" x2="2" y2="8" />
            </svg>
          </button>
        </div>

        <div style={{ flex: 1, overflow: "auto", padding: 14 }}>
          {loading && !issue ? (
            <div style={{ color: "var(--text-muted)", fontSize: 13 }}>Loading issue detail...</div>
          ) : issue ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              <section style={sectionStyle}>
                <h3 style={headingStyle}>Source</h3>
                {issue.sourceUrl ? (
                  <a href={issue.sourceUrl} target="_blank" rel="noreferrer" style={linkStyle}>
                    {issue.sourceUrl}
                  </a>
                ) : (
                  <div style={mutedStyle}>No source URL recorded.</div>
                )}
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 10 }}>
                  {issue.labels.length === 0 ? (
                    <span style={mutedStyle}>No labels</span>
                  ) : issue.labels.map((label) => (
                    <span key={label} style={pillStyle}>{label}</span>
                  ))}
                </div>
              </section>

              <section style={sectionStyle}>
                <h3 style={headingStyle}>Sessions</h3>
                {issue.sessionLinks.length === 0 ? (
                  <div style={mutedStyle}>No session links recorded.</div>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    {issue.sessionLinks.map((link, index) => (
                      <div key={`${link.host}:${link.sessionId}:${index}`} style={{ fontSize: 12, lineHeight: 1.5, minWidth: 0 }}>
                        <div style={{ color: "var(--text)", fontWeight: 600 }}>{link.host}</div>
                        {link.host === "pi" && link.href ? (
                          <a href={link.href} target="_blank" rel="noreferrer" style={linkStyle}>
                            {link.href}
                          </a>
                        ) : (
                          <div style={{ color: "var(--text-muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {metadataLine([
                              `root ${link.rootSessionId}`,
                              `child ${link.childRunId}`,
                              `session ${link.sessionId}`,
                            ])}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </section>

              <section style={sectionStyle}>
                <h3 style={headingStyle}>Accepted Artifacts</h3>
                {issue.acceptedArtifacts.length === 0 ? (
                  <div style={mutedStyle}>No accepted artifacts recorded.</div>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    {issue.acceptedArtifacts.map((artifact) => (
                      <div key={`${artifact.historyId}:${artifact.kind}`} style={{ borderBottom: "1px solid var(--border)", paddingBottom: 8 }}>
                        <div style={{ display: "flex", gap: 8, alignItems: "center", minWidth: 0 }}>
                          <span style={{ ...pillStyle, flexShrink: 0 }}>{artifact.kind}</span>
                          <span style={{ color: "var(--text-muted)", fontSize: 11 }}>history {artifact.historyId}</span>
                        </div>
                        <div style={{ marginTop: 5, color: "var(--text)", fontSize: 12, lineHeight: 1.45 }}>{artifact.summary}</div>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              <section style={sectionStyle}>
                <h3 style={headingStyle}>Inspect Model</h3>
                <pre style={preStyle}>{jsonPreview(issue.inspect)}</pre>
              </section>

              <section style={sectionStyle}>
                <h3 style={headingStyle}>Timeline</h3>
                <NorthstarTimeline events={issue.timeline} />
              </section>
            </div>
          ) : (
            <div style={{ color: "var(--text-muted)", fontSize: 13 }}>Select an issue to inspect.</div>
          )}
        </div>
      </aside>
    </div>
  );
}

const sectionStyle: React.CSSProperties = {
  borderBottom: "1px solid var(--border)",
  paddingBottom: 14,
  minWidth: 0,
};

const headingStyle: React.CSSProperties = {
  margin: "0 0 8px",
  color: "var(--text)",
  fontSize: 12,
  fontWeight: 700,
  textTransform: "uppercase",
  letterSpacing: 0,
};

const mutedStyle: React.CSSProperties = {
  color: "var(--text-muted)",
  fontSize: 12,
};

const linkStyle: React.CSSProperties = {
  color: "var(--accent)",
  fontSize: 12,
  overflowWrap: "anywhere",
};

const pillStyle: React.CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  minHeight: 20,
  maxWidth: "100%",
  padding: "2px 6px",
  border: "1px solid var(--border)",
  borderRadius: 4,
  color: "var(--text-muted)",
  fontSize: 11,
};

const preStyle: React.CSSProperties = {
  margin: 0,
  maxHeight: 320,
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

const buttonStyle: React.CSSProperties = {
  height: 28,
  padding: "0 10px",
  border: "1px solid var(--border)",
  borderRadius: 5,
  background: "var(--bg)",
  color: "var(--text)",
  cursor: "pointer",
  fontSize: 12,
  flexShrink: 0,
};

const iconButtonStyle: React.CSSProperties = {
  width: 28,
  height: 28,
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  border: "1px solid var(--border)",
  borderRadius: 5,
  background: "var(--bg)",
  color: "var(--text-muted)",
  cursor: "pointer",
  padding: 0,
  flexShrink: 0,
};
