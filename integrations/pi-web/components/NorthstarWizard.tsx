"use client";

import { useMemo, useState } from "react";
import type {
  NorthstarBoardCard,
  NorthstarCommandPlan,
  NorthstarConfirmationGate,
  NorthstarWizardPhase,
  NorthstarWizardPhaseState,
  NorthstarWizardState,
} from "@/lib/northstar/types";
import type { NorthstarIssueAction } from "./NorthstarBoard";

const phases: NorthstarWizardPhase[] = ["plan", "setup", "execute", "monitor", "recovery", "report"];

function phaseTitle(phase: NorthstarWizardPhase): string {
  return phase.charAt(0).toUpperCase() + phase.slice(1);
}

function statusColor(status: NorthstarWizardPhaseState["status"]): string {
  if (status === "blocked") return "#ef4444";
  if (status === "waiting_for_confirmation") return "#d97706";
  if (status === "completed") return "#16a34a";
  if (status === "running") return "var(--accent)";
  return "var(--text-muted)";
}

function planHasApprovedGate(plan: NorthstarCommandPlan, gates: NorthstarConfirmationGate[]): boolean {
  return gates.some((gate) => gate.status === "approved" && gate.commandPlanIds.includes(plan.id));
}

function planHasOpenGate(plan: NorthstarCommandPlan, gates: NorthstarConfirmationGate[]): boolean {
  return gates.some((gate) => gate.status === "open" && gate.commandPlanIds.includes(plan.id));
}

function readyIssue(cards: NorthstarBoardCard[]): NorthstarBoardCard | null {
  return cards.find((card) => card.lifecycle === "ready") ?? null;
}

export function NorthstarWizard({
  projectId,
  configPath,
  wizard,
  cards,
  onWizardChange,
  onRunIssueAction,
}: {
  projectId: string;
  configPath: string;
  wizard: NorthstarWizardState;
  cards: NorthstarBoardCard[];
  onWizardChange: (wizard: NorthstarWizardState) => void;
  onRunIssueAction: (issueId: string, action: NorthstarIssueAction) => Promise<void>;
}) {
  const [pending, setPending] = useState<string | null>(null);
  const firstReadyIssue = useMemo(() => readyIssue(cards), [cards]);
  const phaseStateByName = new Map(wizard.phases.map((phaseState) => [phaseState.phase, phaseState]));
  const currentPlans = wizard.commandPlans.filter((plan) => plan.phase === wizard.currentPhase);
  const currentGates = wizard.confirmationGates.filter((gate) => gate.phase === wizard.currentPhase);

  async function postWizardAction(body: Record<string, unknown>) {
    setPending(String(body.action ?? "wizard"));
    try {
      const response = await fetch(`/api/northstar/projects/${encodeURIComponent(projectId)}/wizard/actions?config=${encodeURIComponent(configPath)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const payload = (await response.json()) as { state?: NorthstarWizardState; error?: string };
      if (!response.ok || !payload.state) {
        throw new Error(payload.error ?? `Northstar wizard action failed with ${response.status}`);
      }
      onWizardChange(payload.state);
    } finally {
      setPending(null);
    }
  }

  async function selectPhase(phase: NorthstarWizardPhase) {
    await postWizardAction({ action: "select_phase", phase });
  }

  async function generatePlan() {
    const body: Record<string, unknown> = { action: "generate_command_plan", phase: wizard.currentPhase };
    if (wizard.currentPhase === "execute") {
      if (!firstReadyIssue) {
        body.options = { mode: "single_issue" };
      } else {
        body.issueId = firstReadyIssue.issueId;
        body.options = { mode: "single_issue", issueId: firstReadyIssue.issueId };
      }
    } else if (wizard.currentPhase === "plan") {
      body.options = { mode: "create_issues" };
    }
    await postWizardAction(body);
  }

  async function updateGate(gateId: string, approved: boolean) {
    await postWizardAction({ action: approved ? "approve_gate" : "reject_gate", gateId });
  }

  async function runApproved(plan: NorthstarCommandPlan) {
    if (plan.phase !== "execute" || !firstReadyIssue || !planHasApprovedGate(plan, wizard.confirmationGates)) return;
    setPending(`run:${plan.id}`);
    try {
      await onRunIssueAction(firstReadyIssue.issueId, "start");
    } finally {
      setPending(null);
    }
  }

  return (
    <div style={{ height: "100%", overflow: "auto", background: "var(--bg)", padding: 14 }}>
      <div style={{ display: "grid", gridTemplateColumns: "minmax(180px, 240px) minmax(0, 1fr)", gap: 14, minHeight: "100%" }}>
        <nav style={{ border: "1px solid var(--border)", borderRadius: 6, overflow: "hidden", alignSelf: "start" }}>
          {phases.map((phase) => {
            const state = phaseStateByName.get(phase);
            const selected = wizard.currentPhase === phase;
            return (
              <button
                key={phase}
                type="button"
                onClick={() => selectPhase(phase)}
                disabled={pending !== null}
                style={{
                  width: "100%",
                  minHeight: 50,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  padding: "8px 10px",
                  border: "none",
                  borderBottom: "1px solid var(--border)",
                  background: selected ? "var(--bg-selected)" : "var(--bg)",
                  color: selected ? "var(--text)" : "var(--text-muted)",
                  cursor: pending ? "default" : "pointer",
                  textAlign: "left",
                }}
              >
                <span style={{ minWidth: 0 }}>
                  <span style={{ display: "block", fontSize: 13, fontWeight: 650 }}>{phaseTitle(phase)}</span>
                  <span style={{ display: "block", marginTop: 3, color: statusColor(state?.status ?? "not_started"), fontSize: 11 }}>
                    {state?.status.replaceAll("_", " ") ?? "not started"}
                  </span>
                </span>
              </button>
            );
          })}
        </nav>

        <main style={{ minWidth: 0, display: "flex", flexDirection: "column", gap: 14 }}>
          <section style={panelStyle}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, minWidth: 0 }}>
              <div style={{ minWidth: 0 }}>
                <h2 style={{ margin: 0, color: "var(--text)", fontSize: 16, fontWeight: 700 }}>{phaseTitle(wizard.currentPhase)}</h2>
                <p style={{ margin: "5px 0 0", color: "var(--text-muted)", fontSize: 12, lineHeight: 1.45 }}>
                  {phaseStateByName.get(wizard.currentPhase)?.summary ?? "No phase summary available."}
                </p>
              </div>
              <button type="button" onClick={generatePlan} disabled={pending !== null} style={primaryButtonStyle}>
                Generate Plan
              </button>
            </div>
            {wizard.currentPhase === "execute" && (
              <div style={{ marginTop: 10, color: "var(--text-muted)", fontSize: 12 }}>
                Ready issue: {firstReadyIssue ? `${firstReadyIssue.issueNumber ? `#${firstReadyIssue.issueNumber}` : firstReadyIssue.issueId} ${firstReadyIssue.title}` : "none"}
              </div>
            )}
            {phaseStateByName.get(wizard.currentPhase)?.blockers.length ? (
              <div style={{ marginTop: 10, display: "flex", flexDirection: "column", gap: 5 }}>
                {phaseStateByName.get(wizard.currentPhase)!.blockers.map((blocker) => (
                  <div key={blocker} style={{ color: "#ef4444", fontSize: 12 }}>{blocker}</div>
                ))}
              </div>
            ) : null}
          </section>

          <section style={panelStyle}>
            <h3 style={headingStyle}>Command Plans</h3>
            {currentPlans.length === 0 ? (
              <div style={mutedStyle}>No command plan generated for this phase.</div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                {currentPlans.map((plan) => {
                  const approved = planHasApprovedGate(plan, wizard.confirmationGates);
                  const open = planHasOpenGate(plan, wizard.confirmationGates);
                  const runnable = plan.phase === "execute" && approved && firstReadyIssue !== null;
                  return (
                    <article key={plan.id} style={subPanelStyle}>
                      <div style={{ display: "flex", gap: 8, alignItems: "center", justifyContent: "space-between" }}>
                        <div style={{ minWidth: 0 }}>
                          <div style={{ color: "var(--text)", fontSize: 13, fontWeight: 650, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {plan.description}
                          </div>
                          <div style={{ marginTop: 4, display: "flex", gap: 6, flexWrap: "wrap" }}>
                            <span style={pillStyle}>risk {plan.risk}</span>
                            <span style={pillStyle}>confirmation {plan.requiresConfirmation ? "required" : "not required"}</span>
                            {open && <span style={{ ...pillStyle, color: "#d97706", borderColor: "#d97706" }}>gate open</span>}
                            {approved && <span style={{ ...pillStyle, color: "#16a34a", borderColor: "#16a34a" }}>approved</span>}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => runApproved(plan)}
                          disabled={!runnable || pending !== null}
                          style={{
                            ...buttonStyle,
                            opacity: runnable ? 1 : 0.45,
                            cursor: runnable && pending === null ? "pointer" : "default",
                            width: 104,
                          }}
                        >
                          Run Approved
                        </button>
                      </div>
                      <div style={{ marginTop: 10 }}>
                        <div style={labelStyle}>argv</div>
                        <pre style={preStyle}>{JSON.stringify(plan.argv, null, 2)}</pre>
                      </div>
                      <div style={{ marginTop: 10 }}>
                        <div style={labelStyle}>expected effects</div>
                        <ul style={{ margin: "5px 0 0", paddingLeft: 18, color: "var(--text-muted)", fontSize: 12, lineHeight: 1.5 }}>
                          {plan.expectedEffects.map((effect) => <li key={effect}>{effect}</li>)}
                        </ul>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>

          <section style={panelStyle}>
            <h3 style={headingStyle}>Confirmation Gates</h3>
            {currentGates.length === 0 ? (
              <div style={mutedStyle}>No confirmation gates for this phase.</div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                {currentGates.map((gate) => (
                  <article key={gate.id} style={subPanelStyle}>
                    <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "start" }}>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ color: "var(--text)", fontSize: 13, fontWeight: 650 }}>{gate.title}</div>
                        <div style={{ marginTop: 5, color: "var(--text-muted)", fontSize: 12, lineHeight: 1.45 }}>{gate.reason}</div>
                        <div style={{ marginTop: 6, color: statusColor(gate.status === "open" ? "waiting_for_confirmation" : gate.status === "approved" ? "completed" : "blocked"), fontSize: 11 }}>
                          {gate.status}
                        </div>
                      </div>
                      <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                        <button type="button" onClick={() => updateGate(gate.id, true)} disabled={pending !== null || gate.status !== "open"} style={buttonStyle}>
                          Approve
                        </button>
                        <button type="button" onClick={() => updateGate(gate.id, false)} disabled={pending !== null || gate.status !== "open"} style={buttonStyle}>
                          Reject
                        </button>
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>
        </main>
      </div>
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

const subPanelStyle: React.CSSProperties = {
  border: "1px solid var(--border)",
  borderRadius: 6,
  background: "var(--bg-panel)",
  padding: 10,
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

const mutedStyle: React.CSSProperties = {
  color: "var(--text-muted)",
  fontSize: 12,
};

const labelStyle: React.CSSProperties = {
  color: "var(--text-muted)",
  fontSize: 11,
  fontWeight: 700,
  textTransform: "uppercase",
};

const preStyle: React.CSSProperties = {
  margin: "5px 0 0",
  maxHeight: 160,
  overflow: "auto",
  border: "1px solid var(--border)",
  borderRadius: 5,
  background: "var(--bg)",
  color: "var(--text-muted)",
  padding: 8,
  fontSize: 11,
  lineHeight: 1.45,
  whiteSpace: "pre-wrap",
  wordBreak: "break-word",
};

const pillStyle: React.CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  minHeight: 20,
  padding: "2px 6px",
  border: "1px solid var(--border)",
  borderRadius: 4,
  color: "var(--text-muted)",
  fontSize: 11,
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
  whiteSpace: "nowrap",
};

const primaryButtonStyle: React.CSSProperties = {
  ...buttonStyle,
  background: "var(--accent)",
  borderColor: "var(--accent)",
  color: "white",
  flexShrink: 0,
};
