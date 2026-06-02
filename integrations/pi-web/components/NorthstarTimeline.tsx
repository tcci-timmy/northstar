"use client";

import type { JsonValue, NorthstarRunEvent } from "@/lib/northstar/types";

function formatTime(value: string | null): string {
  if (!value) return "unknown";
  const time = new Date(value);
  if (Number.isNaN(time.getTime())) return value;
  return time.toLocaleString();
}

function previewJson(value: JsonValue): string {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function severityColor(severity: NorthstarRunEvent["severity"]): string {
  if (severity === "error") return "#ef4444";
  if (severity === "warning") return "#d97706";
  return "var(--text-muted)";
}

export function NorthstarTimeline({ events }: { events: NorthstarRunEvent[] }) {
  if (events.length === 0) {
    return (
      <div style={{ color: "var(--text-muted)", fontSize: 12, padding: "10px 0" }}>
        No runtime events recorded.
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      {events.map((event) => (
        <div
          key={event.id}
          style={{
            border: "1px solid var(--border)",
            borderRadius: 6,
            padding: 10,
            background: "var(--bg)",
            minWidth: 0,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
            <span
              style={{
                color: severityColor(event.severity),
                fontSize: 11,
                fontWeight: 700,
                textTransform: "uppercase",
                flexShrink: 0,
              }}
            >
              {event.severity}
            </span>
            <span style={{ color: "var(--text)", fontSize: 12, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {event.eventType}
            </span>
            <span style={{ marginLeft: "auto", color: "var(--text-muted)", fontSize: 11, whiteSpace: "nowrap", flexShrink: 0 }}>
              {formatTime(event.createdAt)}
            </span>
          </div>
          <div style={{ marginTop: 6, color: "var(--text)", fontSize: 12, lineHeight: 1.45 }}>
            {event.summary}
          </div>
          <pre
            style={{
              margin: "8px 0 0",
              maxHeight: 132,
              overflow: "auto",
              border: "1px solid var(--border)",
              borderRadius: 5,
              background: "var(--bg-panel)",
              color: "var(--text-muted)",
              padding: 8,
              fontSize: 11,
              lineHeight: 1.45,
              whiteSpace: "pre-wrap",
              wordBreak: "break-word",
            }}
          >
            {previewJson(event.payloadPreview)}
          </pre>
        </div>
      ))}
    </div>
  );
}
