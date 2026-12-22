import { memo, useState } from "react";
import type { DaemonView } from "../shell/types.js";

interface ShipPanelProps {
  readonly view: DaemonView;
  readonly onCommand: (command: string) => void;
}

export const ShipPanel = memo(function ShipPanel({ view, onCommand }: ShipPanelProps) {
  const [subView, setSubView] = useState<"runtime" | "models">("runtime");
  const runtime = view.runtime ?? null;
  const probe = runtime?.probe ?? null;
  const auth = runtime?.auth ?? null;
  const sessions = runtime?.activeSessions ?? [];
  const models = (view.models ?? {}) as Record<string, unknown>;

  const activeModel = String(models.activeModel ?? models.primaryModel ?? models.defaultModel ?? "Provider default");
  const spendUsd = view.spend.active.kind === "api" ? view.spend.active.spentUsd : 0;
  const capUsd = view.spend.active.kind === "api" ? view.spend.active.capUsd : 0;

  const roles = [
    { role: "Discovery & Q&A", target: "Specification extraction & clarifying questions", model: String(models.discoveryModel ?? activeModel) },
    { role: "Architect", target: "System diagramming & feature contracts", model: String(models.architectModel ?? activeModel) },
    { role: "Planner & Task Author", target: "Work decomposition & scoped checks", model: String(models.plannerModel ?? activeModel) },
    { role: "Feature Workers", target: "Scoped code authoring in isolated worktrees", model: String(models.workerModel ?? activeModel) },
    { role: "QA Verifiers", target: "Clean-worktree red-before-green checks", model: "Deterministic Runner" },
    { role: "Integrators", target: "Feature branch merge & shared wiring", model: String(models.integratorModel ?? activeModel) },
  ];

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

        <button type="button" className="ef-btn primary-cyan" onClick={() => onCommand("runtime-probe")}>
          🚀 Probe Coding Runtime
        </button>
      </div>

      {subView === "runtime" ? (
        <>
          <div
            className={`ef-card ${probe?.installed ? "glow-emerald" : "glow-amber"}`}
            style={{ marginBottom: 14, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}
          >
            <div style={{ fontSize: 13, fontWeight: 600 }}>
              {probe
                ? `${runtime?.activeRuntime ?? "Coding runtime"}: ${probe.status} (${probe.trust})`
                : "Runtime not probed yet — click Probe Coding Runtime to inspect installed version & trust."}
            </div>
            <span className={`ef-pill-badge ${probe?.installed ? "emerald" : "amber"}`}>
              {probe ? (probe.installed ? "Verified" : "Not Installed") : "Pending Probe"}
            </span>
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
                        <td style={{ color: "#94a3b8" }}>Installed</td>
                        <td>
                          <span className={`ef-pill-badge ${probe.installed ? "emerald" : "rose"}`}>
                            {probe.installed ? "YES" : "NO"}
                          </span>
                        </td>
                      </tr>
                      <tr>
                        <td style={{ color: "#94a3b8" }}>Version</td>
                        <td style={{ fontFamily: "var(--efd-mono)" }}>{probe.version ?? "unknown"}</td>
                      </tr>
                      <tr>
                        <td style={{ color: "#94a3b8" }}>ACP Protocol</td>
                        <td>{probe.supportsAcp ? "Supported" : "Missing"}</td>
                      </tr>
                      <tr>
                        <td style={{ color: "#94a3b8" }}>Trust Rating</td>
                        <td><span className="ef-pill-badge emerald">{probe.trust}</span></td>
                      </tr>
                      <tr>
                        <td style={{ color: "#94a3b8" }}>Status / Gate</td>
                        <td>{probe.status} · {probe.gateReason}</td>
                      </tr>
                      {runtime?.binaryPath ? (
                        <tr>
                          <td style={{ color: "#94a3b8" }}>Binary Path</td>
                          <td style={{ fontFamily: "var(--efd-mono)", fontSize: 11.5 }}>{runtime.binaryPath}</td>
                        </tr>
                      ) : null}
                    </tbody>
                  </table>
                ) : (
                  <p style={{ fontSize: 12.5, color: "#94a3b8", margin: 0 }}>
                    No probe receipt recorded yet. Click <strong>Probe Coding Runtime</strong> above.
                  </p>
                )}
              </div>

              <div className="ef-card">
                <div className="ef-section-kicker">ACTIVE CODING SESSIONS ({sessions.length})</div>
                {sessions.length === 0 ? (
                  <p style={{ fontSize: 12.5, color: "#94a3b8", margin: "6px 0 0" }}>
                    No active coding worker sessions running right now.
                  </p>
                ) : (
                  sessions.map((s) => (
                    <div
                      key={s.sessionId}
                      style={{
                        padding: "9px 11px",
                        borderRadius: 8,
                        background: "#0d1119",
                        border: "1px solid rgba(148,163,184,0.14)",
                        marginTop: 8,
                      }}
                    >
                      <div style={{ fontWeight: 600, fontSize: 12.5 }}>{s.taskId} · {s.status}</div>
                      <div style={{ fontSize: 11.5, color: "#94a3b8", fontFamily: "var(--efd-mono)", marginTop: 2 }}>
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
                      {auth?.signedIn ? (auth.provider ?? "Connected Provider") : "Provider key not verified yet"}
                    </div>
                    <div style={{ fontSize: 11.5, color: "#94a3b8" }}>
                      {auth?.signedIn ? `Authenticated via ${auth.source}` : "Probe runtime or configure provider in settings"}
                    </div>
                  </div>
                  <span className={`ef-pill-badge ${auth?.signedIn ? "emerald" : "amber"}`}>
                    {auth?.signedIn ? "✓ Connected" : "Unchecked"}
                  </span>
                </div>

                <div className="ef-section-kicker">Operations Blueprint</div>
                <div style={{ display: "flex", flexDirection: "column", gap: 7, marginTop: 6 }}>
                  <div className="ef-kpi-card" style={{ padding: "9px 12px", display: "flex", justifyContent: "space-between" }}>
                    <span style={{ color: "#94a3b8", fontSize: 12 }}>Workspace</span>
                    <span style={{ fontFamily: "var(--efd-mono)", fontSize: 11.5 }}>
                      {view.projectInfo?.workspaceDir || view.project.name}
                    </span>
                  </div>
                  <div className="ef-kpi-card" style={{ padding: "9px 12px", display: "flex", justifyContent: "space-between" }}>
                    <span style={{ color: "#94a3b8", fontSize: 12 }}>Git Branch</span>
                    <span style={{ fontFamily: "var(--efd-mono)", fontSize: 12 }}>{view.project.branch}</span>
                  </div>
                  <div className="ef-kpi-card" style={{ padding: "9px 12px", display: "flex", justifyContent: "space-between" }}>
                    <span style={{ color: "#94a3b8", fontSize: 12 }}>Preview URL</span>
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
            <table className="ef-table">
              <thead>
                <tr>
                  <th>Role</th>
                  <th>Assigned Model</th>
                </tr>
              </thead>
              <tbody>
                {roles.map((r) => (
                  <tr key={r.role}>
                    <td>
                      <div style={{ fontWeight: 600, color: "#eef2ff" }}>{r.role}</div>
                      <div style={{ fontSize: 11, color: "#64748b" }}>{r.target}</div>
                    </td>
                    <td><span className="ef-pill-badge indigo">{r.model}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="ef-card">
            <div className="ef-section-kicker">SPEND TELEMETRY ({view.project.name})</div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginTop: 8 }}>
              <div className="ef-kpi-card">
                <div className="ef-kpi-val">${spendUsd.toFixed(2)}</div>
                <div className="ef-kpi-label">Recorded Spend</div>
              </div>
              <div className="ef-kpi-card">
                <div className="ef-kpi-val">{capUsd > 0 ? `$${capUsd.toFixed(2)}` : "Unset"}</div>
                <div className="ef-kpi-label">Budget Cap</div>
                {capUsd > 0 ? (
                  <div className="ef-progress-track" style={{ marginTop: 6 }}>
                    <div className="ef-progress-fill" style={{ width: `${String(Math.min(100, Math.round((spendUsd / capUsd) * 100)))}%` }} />
                  </div>
                ) : null}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
});
