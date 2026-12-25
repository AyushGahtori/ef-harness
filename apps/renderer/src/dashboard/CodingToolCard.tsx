// The coding tool EF builds with: a technical look, so it lives under Diagnostics.
import type { DaemonView } from "../shell/types.js";

export function CodingToolCard({ view }: { readonly view: DaemonView }) {
  const runtime = view.runtime ?? null;
  const probe = runtime?.probe ?? null;
  const sessions = runtime?.activeSessions ?? [];
  return (
    <>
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
                    Not checked yet. Press <strong>Check coding tool</strong> under Health check.
                  </p>
                )}
              </div>

              <div className="ef-card">
                <div className="ef-section-kicker">CODING SESSIONS RUNNING NOW ({sessions.length})</div>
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
    </>
  );
}
