import { HEARTBEAT_KEYS, sameViewExcept } from "../shell/view-state.js";
import { memo, useState } from "react";
import type { GatewayRole } from "@ef-harness/shared-contracts/packets/discovery-rpc.js";
import { ActionButton } from "./ActionButton.js";
import { codingToolStatus } from "./runtime-status.js";
import { LandingCard } from "./LandingCard.js";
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
}

export const ShipPanel = memo(function ShipPanel({ view, onCommand }: ShipPanelProps) {
  const [subView, setSubView] = useState<"runtime" | "models">("runtime");
  const runtime = view.runtime ?? null;
  const probe = runtime?.probe ?? null;
  const auth = runtime?.auth ?? null;
  const sessions = runtime?.activeSessions ?? [];
  const models = view.models;
  const tool = codingToolStatus(runtime);
  const git = view.git ?? null;
  const money = (microUsd: number): string => `$${(microUsd / 1_000_000).toFixed(2)}`;
  const modelFor = (role: GatewayRole): string => {
    const route = models?.routes?.[role];
    if (route) return route.model.length > 0 ? `${route.model} (${route.id})` : route.id;
    return models?.configured ? (models.roles[role] ?? "—") : "—";
  };

  return (
    <div className="ef-dash-panel" data-panel="ship">
      <div className="ef-sub-bar">
        <div className="ef-seg-group">
          <button type="button" className={`ef-seg-btn ${subView === "runtime" ? "active" : ""}`} onClick={() => setSubView("runtime")}>
            Runtime &amp; Operations
          </button>
          <button type="button" className={`ef-seg-btn ${subView === "models" ? "active" : ""}`} onClick={() => setSubView("models")}>
            Model Settings &amp; Spend
          </button>
        </div>

        <ActionButton view={view} command="runtime-probe" onCommand={onCommand} className="ef-btn primary-cyan">
          Check coding tool
        </ActionButton>
      </div>

      {subView === "runtime" ? (
        <>
          <LandingCard view={view} onCommand={onCommand} />
          <div
            className={`ef-card ${tool.tone === "emerald" ? "glow-emerald" : tool.tone === "grey" ? "" : "glow-amber"}`}
            data-coding-tool={tool.tone}
            style={{ marginBottom: 14, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}
          >
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 13, fontWeight: 600, overflowWrap: "anywhere" }}>{tool.headline}</div>
              <div style={{ fontSize: 12, color: "var(--efd-text-muted)", marginTop: 3, overflowWrap: "anywhere" }}>{tool.detail}</div>
            </div>
            <span className={`ef-pill-badge ${tool.tone === "grey" ? "" : tool.tone}`}>{tool.badge}</span>
          </div>

          <div className="ef-grid-2">
            <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              <div className="ef-card">
                <div className="ef-section-kicker">RUNTIME PROBE RECEIPT</div>
                <h3 className="ef-section-title">Coding Engine Environment</h3>
                {probe ? (
                  <table className="ef-table">
                    <tbody>
                      <tr>
                        <td style={{ color: "var(--efd-text-muted)" }}>Installed</td>
                        <td>
                          <span className={`ef-pill-badge ${probe.installed ? "emerald" : "rose"}`}>
                            {probe.installed ? "YES" : "NO"}
                          </span>
                        </td>
                      </tr>
                      <tr>
                        <td style={{ color: "var(--efd-text-muted)" }}>Version</td>
                        <td style={{ fontFamily: "var(--efd-mono)" }}>{probe.version ?? "unknown"}</td>
                      </tr>
                      <tr>
                        <td style={{ color: "var(--efd-text-muted)" }}>ACP Protocol</td>
                        <td>{probe.supportsAcp ? "Supported" : "Missing"}</td>
                      </tr>
                      <tr>
                        <td style={{ color: "var(--efd-text-muted)" }}>Trust Rating</td>
                        <td><span className={`ef-pill-badge ${probe.trust === "conformance_verified" ? "emerald" : "rose"}`}>{probe.trust === "conformance_verified" ? "Passed checks" : "Did not pass checks"}</span></td>
                      </tr>
                      <tr>
                        <td style={{ color: "var(--efd-text-muted)" }}>Status / Gate</td>
                        <td>{probe.status} · {probe.gateReason}</td>
                      </tr>
                      {runtime?.binaryPath ? (
                        <tr>
                          <td style={{ color: "var(--efd-text-muted)" }}>Binary Path</td>
                          <td style={{ fontFamily: "var(--efd-mono)", fontSize: 12 }}>{runtime.binaryPath}</td>
                        </tr>
                      ) : null}
                    </tbody>
                  </table>
                ) : (
                  <p style={{ fontSize: 12.5, color: "var(--efd-text-muted)", margin: 0 }}>
                    Not checked yet. Press <strong>Check coding tool</strong> above.
                  </p>
                )}
              </div>

              <div className="ef-card">
                <div className="ef-section-kicker">ACTIVE CODING SESSIONS ({sessions.length})</div>
                {sessions.length === 0 ? (
                  <p style={{ fontSize: 12.5, color: "var(--efd-text-muted)", margin: "6px 0 0" }}>
                    No active coding worker sessions running right now.
                  </p>
                ) : (
                  sessions.map((s) => (
                    <div
                      key={s.sessionId}
                      style={{
                        padding: "9px 11px",
                        borderRadius: 8,
                        background: "var(--efd-bg-inset)",
                        border: "1px solid var(--efd-border)",
                        marginTop: 8,
                      }}
                    >
                      <div style={{ fontWeight: 600, fontSize: 12.5 }}>{s.taskId} · {s.status}</div>
                      <div style={{ fontSize: 12, color: "var(--efd-text-muted)", fontFamily: "var(--efd-mono)", marginTop: 2 }}>
                        {s.sessionId} · {s.mode} · pid {s.pid}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>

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
        </>
      ) : (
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
      )}
    </div>
  );
}, sameViewExcept(HEARTBEAT_KEYS));
