import { HEARTBEAT_KEYS, sameViewExcept } from "../shell/view-state.js";
import { memo } from "react";
import type { GatewayRole } from "@ef-harness/shared-contracts/packets/discovery-rpc.js";
import { ActionButton } from "./ActionButton.js";
import { LandingCard } from "./LandingCard.js";
import { ReadyCard } from "./ReadyCard.js";
import type { DashboardCommand } from "../shell/commands.js";
import type { DaemonView } from "../shell/types.js";

const MODEL_ROLES: readonly { readonly role: GatewayRole; readonly label: string; readonly does: string }[] = [
  { role: "discoveryPrimary", label: "Discovery & questions", does: "Asks what you want built" },
  { role: "discoveryStrongerReviewer", label: "Second reviewer", does: "Re-checks hard answers" },
  { role: "architect", label: "Architect", does: "Draws the parts and how they connect" },
  { role: "featurePlanner", label: "Feature planner", does: "Splits the work into features" },
  { role: "taskAuthor", label: "Task writer", does: "Writes each task and its checks" },
  { role: "worker", label: "Coding workers", does: "Write the code" },
  { role: "narrativeWriter", label: "Summaries", does: "Writes the plain-language reports" },
];

interface ShipPanelProps {
  readonly view: DaemonView;
  readonly onCommand: (command: DashboardCommand) => void;
  readonly onOpenApp?: () => void;
}

export const ShipPanel = memo(function ShipPanel({ view, onCommand, onOpenApp = () => {} }: ShipPanelProps) {
  const auth = view.runtime?.auth ?? null;
  const models = view.models;
  const git = view.git ?? null;
  const money = (microUsd: number): string => `$${(microUsd / 1_000_000).toFixed(2)}`;
  const modelFor = (role: GatewayRole): string => {
    const route = models?.routes?.[role];
    if (route) return route.model.length > 0 ? `${route.model} (${route.id})` : route.id;
    return models?.configured ? (models.roles[role] ?? "—") : "—";
  };

  return (
    <div className="ef-dash-panel" data-panel="ship">
      <ReadyCard view={view} onCommand={onCommand} onOpenApp={onOpenApp} />
      {view.auditProof ? (
        <section className="ef-card" data-audit-proof="true" style={{ marginBottom: 14 }}>
          <div className="ef-section-kicker">VERIFICATION &amp; KNOWLEDGE PROOF</div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
            <span className="ef-pill-badge indigo">KB lookups: {String(view.auditProof.kbSearchesRecorded)}</span>
            <span className="ef-pill-badge emerald">Cached checks passed: {String(view.auditProof.cachedChecksPassed)}</span>
            <span className={`ef-pill-badge ${view.auditProof.assumptionsEscalated > 0 ? "amber" : ""}`}>
              Assumptions: {String(view.auditProof.assumptionsOpen)} open
              {view.auditProof.assumptionsEscalated > 0 ? ` · ${String(view.auditProof.assumptionsEscalated)} escalated` : ""}
            </span>
          </div>
        </section>
      ) : null}
      <details className="ef-plan-details" data-advanced="true">
        <summary>Advanced: publishing with Git, connections and models</summary>
          <LandingCard view={view} onCommand={onCommand} />
          <div style={{ display: "flex", flexDirection: "column", gap: 14, marginBottom: 14 }}>
            <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              <div className="ef-card">
                <div className="ef-section-kicker">PROVIDER &amp; MODEL CONNECTIONS</div>
                <div
                  className={`ef-card ${auth?.signedIn ? "glow-emerald" : "glow-amber"}`}
                  style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "11px 13px", marginTop: 8, marginBottom: 14 }}
                >
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 13 }}>
                      {!auth ? "Sign-in not checked yet" : auth.signedIn ? (auth.provider ?? "Connected provider") : "No provider signed in"}
                    </div>
                    <div style={{ fontSize: 12, color: "var(--efd-text-muted)" }}>
                      {auth?.signedIn ? "Key provided by EF Harness" : "Add or check a connection under System, Connections"}
                    </div>
                  </div>
                  <span className={`ef-pill-badge ${auth?.signedIn ? "emerald" : auth ? "amber" : ""}`}>
                    {!auth ? "Not checked yet" : auth.signedIn ? "✓ Connected" : "Signed out"}
                  </span>
                </div>

                <div className="ef-section-kicker">Operations Blueprint</div>
                <div style={{ display: "flex", flexDirection: "column", gap: 7, marginTop: 6 }}>
                  <div className="ef-kpi-card" style={{ padding: "9px 12px", display: "flex", justifyContent: "space-between" }}>
                    <span style={{ color: "var(--efd-text-muted)", fontSize: 12 }}>Workspace</span>
                    <span style={{ fontFamily: "var(--efd-mono)", fontSize: 12 }}>
                      {view.projectInfo?.workspaceDir || view.project.name}
                    </span>
                  </div>
                  <div className="ef-kpi-card" data-git-state={git === null ? "unknown" : git.repo ? "repo" : "none"} style={{ padding: "9px 12px", display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                    <span style={{ color: "var(--efd-text-muted)", fontSize: 12 }}>Git</span>
                    {git === null ? (
                      <span style={{ fontSize: 12 }}>Not checked yet</span>
                    ) : !git.repo ? (
                      <span style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", fontSize: 12 }}>
                        No git repository
                        <ActionButton view={view} command="setup-git" onCommand={onCommand}>Set up git</ActionButton>
                      </span>
                    ) : (
                      <span style={{ fontFamily: "var(--efd-mono)", fontSize: 12, textAlign: "right", overflowWrap: "anywhere" }}>
                        {git.branch ?? "No branch yet"}
                        {git.changedFiles === null ? "" : git.changedFiles === 0 ? " · no changes" : ` · ${String(git.changedFiles)} changed`}
                        <br />
                        <span style={{ color: "var(--efd-text-muted)" }}>{git.lastCommit ? `${git.lastCommit.hash} ${git.lastCommit.subject}` : "No commit yet"}</span>
                      </span>
                    )}
                  </div>
                  <div className="ef-kpi-card" style={{ padding: "9px 12px", display: "flex", justifyContent: "space-between" }}>
                    <span style={{ color: "var(--efd-text-muted)", fontSize: 12 }}>Preview URL</span>
                    <span style={{ fontFamily: "var(--efd-mono)", fontSize: 12 }}>{view.previewUrl ?? "Not running"}</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        <div className="ef-grid-2">
          <div className="ef-card">
            <div className="ef-section-kicker">AI TEAM ROLES &amp; MODEL CONFIGURATION</div>
            <h3 className="ef-section-title">Configured Roles</h3>
            {!models?.configured ? (
              <p role="status" style={{ fontSize: 12.5, color: "var(--efd-text-muted)" }}>No AI connection yet. Add one under System, Connections.</p>
            ) : null}
            <table className="ef-table">
              <thead>
                <tr>
                  <th>Role</th>
                  <th>Model</th>
                </tr>
              </thead>
              <tbody>
                {MODEL_ROLES.map((r) => (
                  <tr key={r.role}>
                    <td>
                      <div style={{ fontWeight: 600, color: "var(--efd-text)" }}>{r.label}</div>
                      <div style={{ fontSize: 12, color: "var(--efd-text-dim)" }}>{r.does}</div>
                    </td>
                    <td><span className="ef-pill-badge indigo" data-role-model={r.role}>{modelFor(r.role)}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="ef-card">
            <div className="ef-section-kicker">SPEND TELEMETRY ({view.project.name})</div>
            <p data-spend-line="true" style={{ fontSize: 13.5, margin: "8px 0 0", fontVariantNumeric: "tabular-nums" }}>
              {models
                ? `${money(models.spentMicroUsd)} spent · ${money(models.reservedMicroUsd)} reserved · ${models.capMicroUsd > 0 ? `${money(models.capMicroUsd)} limit` : "no limit set"}`
                : "Spend: —"}
            </p>
            {models && models.capMicroUsd > 0 ? (
              <div className="ef-progress-track" style={{ marginTop: 8 }}>
                <div className="ef-progress-fill" style={{ width: `${String(Math.min(100, Math.round((models.spentMicroUsd / models.capMicroUsd) * 100)))}%` }} />
              </div>
            ) : null}
          </div>
        </div>
      </details>
    </div>
  );
}, sameViewExcept(HEARTBEAT_KEYS));
