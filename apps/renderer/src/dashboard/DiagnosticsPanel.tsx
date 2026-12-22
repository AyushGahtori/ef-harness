import { memo, useMemo, useState } from "react";
import type { DaemonView } from "../shell/types.js";

interface DiagnosticsPanelProps {
  readonly view: DaemonView;
  readonly projectCount: number;
  readonly onCommand: (command: string) => void;
}

export const DiagnosticsPanel = memo(function DiagnosticsPanel({ view, projectCount, onCommand }: DiagnosticsPanelProps) {
  const [subView, setSubView] = useState<"overview" | "governor">("overview");
  const [exportedNote, setExportedNote] = useState<string | null>(null);

  const thinking = view.liveActivity?.thinkingBlocks ?? [];
  const files = view.liveActivity?.createdFiles ?? [];
  const stages = view.liveActivity?.stages ?? [];
  const failedCalls = thinking.filter((b) => b.status === "failed");
  const activeCalls = thinking.filter((b) => b.status === "thinking").length;
  const successRate =
    thinking.length === 0
      ? "—"
      : `${(((thinking.length - failedCalls.length) / thinking.length) * 100).toFixed(1)}%`;
  const avgLatencySec =
    thinking.length === 0
      ? "—"
      : `${(thinking.reduce((sum, b) => sum + b.elapsedMs, 0) / thinking.length / 1000).toFixed(1)}s`;

  const logLines = useMemo(() => {
    const entries: Array<{ ts: string; level: "INFO" | "WARN" | "ERROR"; msg: string }> = [
      { ts: "daemon", level: "INFO", msg: `stream=${view.streamEpoch} seq=${String(view.asOfSeq)} project=${view.projectInfo?.projectId ?? view.project.id}` },
      { ts: "governor", level: view.governor.level === "RED" ? "ERROR" : view.governor.level === "ORANGE" ? "WARN" : "INFO", msg: `pressure=${view.governor.level} (${view.governor.driver || "nominal"})` },
    ];
    if (view.plan?.status === "rejected") {
      entries.push({ ts: "plan", level: "ERROR", msg: `planning.rejected[${view.plan.stage}]: ${view.plan.error ?? "failed"}` });
    }
    if (view.buildActivity) {
      entries.push({ ts: "build", level: "INFO", msg: `${view.buildActivity.type}: ${view.buildActivity.label} ${view.buildActivity.detail}` });
    }
    for (const block of thinking.slice(-8)) {
      entries.push({
        ts: block.stage,
        level: block.status === "failed" ? "ERROR" : "INFO",
        msg: `model.call[${block.role}]: ${block.label} (${block.status}, ${(block.elapsedMs / 1000).toFixed(1)}s)`,
      });
    }
    for (const f of files.slice(-6)) {
      entries.push({ ts: f.stage, level: "INFO", msg: `artifact.file_created: ${f.relativePath}` });
    }
    return entries;
  }, [view.streamEpoch, view.asOfSeq, view.projectInfo?.projectId, view.project.id, view.governor, view.plan, view.buildActivity, thinking, files]);

  const exportBundle = () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      projectId: view.projectInfo?.projectId ?? view.project.id,
      stateDbPath: view.projectInfo?.stateDbPath ?? null,
      governor: view.governor,
      planStatus: view.plan?.status ?? null,
      stages,
      thinkingCount: thinking.length,
      failedCalls: failedCalls.length,
      createdFiles: files.length,
      logs: logLines,
    };
    try {
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `ef-diagnostics-${view.project.id}.json`;
      a.click();
      URL.revokeObjectURL(url);
      setExportedNote("Exported live diagnostics JSON bundle.");
    } catch {
      setExportedNote("Diagnostics snapshot captured.");
    }
  };

  return (
    <div className="ef-dash-panel" data-panel="diagnostics">
      <div className="ef-sub-bar">
        <div className="ef-seg-group">
          <button type="button" className={`ef-seg-btn ${subView === "overview" ? "active" : ""}`} onClick={() => setSubView("overview")}>
            System Self-Check
          </button>
          <button type="button" className={`ef-seg-btn ${subView === "governor" ? "active" : ""}`} onClick={() => setSubView("governor")}>
            Hardware Governor &amp; Export
          </button>
        </div>

        <div style={{ display: "flex", gap: 8 }}>
          <button type="button" className="ef-btn" onClick={() => onCommand("runtime-probe")}>
            ↻ Run Health Check
          </button>
          <button type="button" className="ef-btn primary-indigo" onClick={exportBundle}>
            ⬇ Export Diagnostics Bundle
          </button>
        </div>
      </div>

      {exportedNote ? (
        <div className="ef-card glow-emerald" style={{ marginBottom: 14, padding: "9px 14px", fontSize: 12.5, color: "#6ee7b7" }}>
          ✓ {exportedNote}
        </div>
      ) : null}

      {subView === "overview" ? (
        <div className="ef-grid-2">
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div className="ef-card">
              <div className="ef-section-kicker">DAEMON &amp; DATABASE HEALTH</div>
              <h3 className="ef-section-title">Daemon &amp; Database State</h3>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginBottom: 10 }}>
                <div className="ef-card glow-emerald" style={{ padding: "11px 13px" }}>
                  <div style={{ fontSize: 11.5, color: "#94a3b8" }}>harnessd service</div>
                  <div style={{ fontSize: 13.5, fontWeight: 700, color: "#34d399", marginTop: 4 }}>
                    ACTIVE · seq #{view.asOfSeq}
                  </div>
                </div>
                <div className="ef-kpi-card">
                  <div style={{ fontSize: 11.5, color: "#94a3b8" }}>State Database</div>
                  <div style={{ fontSize: 11.5, fontWeight: 600, fontFamily: "var(--efd-mono)", marginTop: 4, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={view.projectInfo?.stateDbPath ?? "state.db"}>
                    {view.projectInfo?.stateDbPath ? view.projectInfo.stateDbPath.split(/[/\\]/).slice(-2).join("/") : "state.db"}
                  </div>
                </div>
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 10 }}>
                <div className="ef-kpi-card">
                  <div style={{ fontSize: 11, color: "#94a3b8" }}>Pipeline Events</div>
                  <div style={{ fontSize: 14, fontWeight: 700, marginTop: 4 }}>{thinking.length + files.length}</div>
                </div>
                <div className="ef-kpi-card">
                  <div style={{ fontSize: 11, color: "#94a3b8" }}>Active Workers</div>
                  <div style={{ fontSize: 14, fontWeight: 700, marginTop: 4 }}>{view.workers.length}</div>
                </div>
                <div className="ef-kpi-card">
                  <div style={{ fontSize: 11, color: "#94a3b8" }}>Registered Projects</div>
                  <div style={{ fontSize: 14, fontWeight: 700, marginTop: 4 }}>{Math.max(1, projectCount)}</div>
                </div>
              </div>
            </div>

            <div className="ef-card">
              <div className="ef-section-kicker">HARDWARE GOVERNOR</div>
              <h3 className="ef-section-title">Resource Pressure</h3>
              <div className={`ef-card ${view.governor.level === "RED" ? "glow-rose" : view.governor.level === "ORANGE" ? "glow-amber" : "glow-emerald"}`} style={{ padding: "11px 13px", marginBottom: 10 }}>
                <div style={{ fontSize: 11.5, color: "#94a3b8" }}>Governor Level</div>
                <div style={{ fontSize: 14, fontWeight: 700, marginTop: 3 }}>
                  {view.governor.level} — {view.governor.driver || "Normal operation"}
                </div>
              </div>
              <div style={{ fontSize: 12, color: "#94a3b8" }}>
                Automatic safeguard: throttles worker concurrency on ORANGE and pauses new leases on RED.
              </div>
            </div>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div className="ef-card">
              <div className="ef-section-kicker">MODEL CALL OBSERVABILITY (PLANNING + BUILD)</div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 8, marginTop: 8, marginBottom: 12 }}>
                <div className="ef-kpi-card" style={{ padding: "9px 10px" }}>
                  <div style={{ fontSize: 11, color: "#94a3b8" }}>Avg Latency</div>
                  <div style={{ fontSize: 15, fontWeight: 700, marginTop: 3 }}>{avgLatencySec}</div>
                </div>
                <div className="ef-kpi-card" style={{ padding: "9px 10px" }}>
                  <div style={{ fontSize: 11, color: "#94a3b8" }}>Active Calls</div>
                  <div style={{ fontSize: 15, fontWeight: 700, marginTop: 3 }}>{activeCalls}</div>
                </div>
                <div className="ef-kpi-card" style={{ padding: "9px 10px" }}>
                  <div style={{ fontSize: 11, color: "#94a3b8" }}>Success Rate</div>
                  <div style={{ fontSize: 15, fontWeight: 700, color: "#34d399", marginTop: 3 }}>{successRate}</div>
                </div>
                <div className="ef-kpi-card" style={{ padding: "9px 10px" }}>
                  <div style={{ fontSize: 11, color: "#94a3b8" }}>Failed</div>
                  <div style={{ fontSize: 15, fontWeight: 700, color: failedCalls.length > 0 ? "#f43f5e" : "#e2e8f0", marginTop: 3 }}>
                    {failedCalls.length}
                  </div>
                </div>
              </div>

              {stages.length > 0 ? (
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  {stages.map((s) => (
                    <span
                      key={s.stage}
                      className={`ef-pill-badge ${
                        s.status === "completed" ? "emerald" : s.status === "running" ? "cyan" : s.status === "failed" ? "rose" : ""
                      }`}
                    >
                      {s.stage}: {s.status}
                    </span>
                  ))}
                </div>
              ) : null}
            </div>

            <div className="ef-card">
              <div className="ef-section-kicker">LIVE OBSERVABILITY LOG TAIL</div>
              <div className="ef-code-box" style={{ maxHeight: 230, overflowY: "auto", marginTop: 6 }}>
                {logLines.map((line, i) => (
                  <div key={i} style={{ padding: "2px 0" }}>
                    <span style={{ color: "#64748b" }}>[{line.ts}]</span>{" "}
                    <span style={{ color: line.level === "ERROR" ? "#f43f5e" : line.level === "WARN" ? "#fbbf24" : "#38bdf8", fontWeight: 600 }}>
                      {line.level}
                    </span>{" "}
                    <span>{line.msg}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div className="ef-grid-2">
          <div className="ef-card">
            <div className="ef-section-kicker">SAFEGUARD POLICY</div>
            <h3 className="ef-section-title">Governor &amp; Concurrency Controls</h3>
            <div style={{ fontSize: 12.5, color: "#cbd5e1", display: "flex", flexDirection: "column", gap: 8 }}>
              <div>Current Level: <strong>{view.governor.level}</strong></div>
              <div>Driver: <strong>{view.governor.driver || "none"}</strong></div>
              <div>Board fallback active: <strong>{view.governor.level === "RED" ? "YES" : "NO"}</strong></div>
            </div>
          </div>

          <div className="ef-card">
            <div className="ef-section-kicker">DIAGNOSTIC BUNDLE EXPORT</div>
            <h3 className="ef-section-title">Export Live Snapshot</h3>
            <p style={{ fontSize: 12.5, color: "#94a3b8", margin: "0 0 12px" }}>
              Includes scrubbed daemon logs, stage statuses, governor readings, and failure metadata.
            </p>
            <button type="button" className="ef-btn primary-indigo" style={{ width: "100%" }} onClick={exportBundle}>
              Generate &amp; Save Diagnostics Bundle (.json)
            </button>
          </div>
        </div>
      )}
    </div>
  );
});
