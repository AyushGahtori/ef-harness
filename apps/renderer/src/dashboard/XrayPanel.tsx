import { memo, useMemo, useState } from "react";
import type { DaemonView } from "../shell/types.js";
import { parseArchitecturePayload } from "../canvas/graph/daemon-architecture-repo.js";

interface XrayPanelProps {
  readonly view: DaemonView;
  readonly onSelectCanvas: () => void;
}

interface NormalizedArea {
  readonly id: string;
  readonly name: string;
  readonly keyFiles: readonly string[];
  readonly fileCount: number;
  readonly symbolCount: number;
  readonly health: "healthy" | "degraded" | "broken" | "unknown";
  readonly disposition: string;
  readonly anomalies: readonly { readonly severity: "high" | "medium" | "low"; readonly message: string; readonly path?: string }[];
}

export const XrayPanel = memo(function XrayPanel({ view, onSelectCanvas }: XrayPanelProps) {
  const [selectedAreaId, setSelectedAreaId] = useState<string | null>(null);
  const arch = useMemo(() => parseArchitecturePayload(view.architecture ?? null), [view.architecture]);
  const snapshot = view.xray ?? null;

  const areas = useMemo<readonly NormalizedArea[]>(() => {
    if (snapshot && snapshot.areas.length > 0) {
      return snapshot.areas.map((a) => ({
        id: a.id,
        name: a.name,
        keyFiles: a.keyFiles,
        fileCount: a.fileCount,
        symbolCount: a.symbolCount,
        health: a.health,
        disposition: a.disposition === "undecided" ? `Suggested: ${a.suggestedDisposition}` : a.disposition,
        anomalies: a.anomalies,
      }));
    }
    const features = (arch?.nodes ?? []).filter((n) => n.kind === "feature");
    const planTasks = view.plan?.tasks ?? [];
    return features.map((feat) => {
      const files = [...new Set(planTasks.filter((t) => t.featureId === feat.id).flatMap((t) => t.writeScope))];
      return {
        id: feat.id,
        name: feat.title || feat.id,
        keyFiles: files.slice(0, 4),
        fileCount: files.length,
        symbolCount: planTasks.filter((t) => t.featureId === feat.id).length,
        health: "unknown" as const,
        disposition: "Planned (greenfield)",
        anomalies: [],
      };
    });
  }, [snapshot, arch, view.plan]);

  const healthyCount = snapshot ? snapshot.summary.healthy : areas.filter((a) => a.health === "healthy").length;
  const degradedCount = snapshot ? snapshot.summary.degraded : areas.filter((a) => a.health === "degraded").length;
  const brokenCount = snapshot ? snapshot.summary.broken : areas.filter((a) => a.health === "broken").length;
  const totalAnomalies = snapshot ? snapshot.summary.totalAnomalies : areas.reduce((s, a) => s + a.anomalies.length, 0);
  const selectedArea = areas.find((a) => a.id === selectedAreaId) ?? null;

  return (
    <div className="ef-dash-panel" data-panel="xray">
      <div className="ef-sub-bar">
        <span className={`ef-pill-badge ${snapshot ? "emerald" : "indigo"}`}>
          {snapshot
            ? `Repository X-Ray · Commit ${snapshot.commitSha.slice(0, 10)}`
            : "Greenfield Project · Showing Planned Feature Modules (Run X-Ray after code lands)"}
        </span>
        <button type="button" className="ef-btn" onClick={onSelectCanvas}>
          Open Architecture Canvas
        </button>
      </div>

      <div className="ef-grid-5" style={{ marginBottom: 14 }}>
        <div className="ef-card">
          <div className="ef-kpi-val">{areas.length}</div>
          <div className="ef-kpi-label">App Areas</div>
          <div className="ef-kpi-sub">{snapshot ? "Scanned" : "Planned"}</div>
        </div>
        <div className="ef-card glow-emerald">
          <div className="ef-kpi-val" style={{ color: "#34d399" }}>{healthyCount}</div>
          <div className="ef-kpi-label">Healthy</div>
        </div>
        <div className="ef-card glow-amber">
          <div className="ef-kpi-val" style={{ color: "#fbbf24" }}>{degradedCount}</div>
          <div className="ef-kpi-label">Degraded</div>
        </div>
        <div className="ef-card glow-rose">
          <div className="ef-kpi-val" style={{ color: "#f43f5e" }}>{brokenCount}</div>
          <div className="ef-kpi-label">Broken</div>
        </div>
        <div className="ef-card">
          <div className="ef-kpi-val">{totalAnomalies}</div>
          <div className="ef-kpi-label">Anomalies</div>
          <div className="ef-kpi-sub">Total findings</div>
        </div>
      </div>

      {selectedArea ? (
        <div>
          <div className="ef-sub-bar">
            <button type="button" className="ef-btn" onClick={() => setSelectedAreaId(null)}>
              ← Back to All Areas
            </button>
            <span className="ef-pill-badge">{selectedArea.fileCount} files · {selectedArea.symbolCount} units</span>
          </div>
          <div className="ef-grid-2">
            <div className="ef-card">
              <div className="ef-section-kicker">ANOMALIES &amp; DEFECTS</div>
              <h3 className="ef-section-title">{selectedArea.name}</h3>
              {selectedArea.anomalies.length === 0 ? (
                <div className="ef-card glow-emerald" style={{ padding: 12, fontSize: 12.5, color: "#6ee7b7" }}>
                  0 anomalies recorded for {selectedArea.name}. Disposition: {selectedArea.disposition}.
                </div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {selectedArea.anomalies.map((an, idx) => (
                    <div key={idx} className={`ef-card ${an.severity === "high" ? "glow-rose" : "glow-amber"}`} style={{ padding: 11 }}>
                      <span className={`ef-pill-badge ${an.severity === "high" ? "rose" : "amber"}`}>{an.severity.toUpperCase()}</span>
                      <div style={{ marginTop: 6, fontSize: 12.5 }}>{an.message}</div>
                      {an.path ? <div style={{ fontSize: 11, color: "#94a3b8", fontFamily: "var(--efd-mono)", marginTop: 3 }}>{an.path}</div> : null}
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="ef-card">
              <div className="ef-section-kicker">KEY FILES</div>
              <h3 className="ef-section-title">Module Scope</h3>
              <div className="ef-code-box">
                {selectedArea.keyFiles.length > 0 ? selectedArea.keyFiles.join("\n") : "No files written yet."}
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div className="ef-card" style={{ padding: 0, overflow: "hidden" }}>
          <table className="ef-table">
            <thead>
              <tr>
                <th>App Area</th>
                <th>Health</th>
                <th>Size</th>
                <th>Disposition</th>
                <th>Anomalies</th>
              </tr>
            </thead>
            <tbody>
              {areas.length === 0 ? (
                <tr>
                  <td colSpan={5} style={{ textAlign: "center", color: "#94a3b8", padding: 28 }}>
                    No App Areas mapped yet. Complete architecture or open an existing codebase to scan.
                  </td>
                </tr>
              ) : (
                areas.map((area) => (
                  <tr key={area.id} style={{ cursor: "pointer" }} onClick={() => setSelectedAreaId(area.id)}>
                    <td>
                      <div style={{ fontWeight: 600, color: "#fff" }}>{area.name}</div>
                      {area.keyFiles.length > 0 ? (
                        <div style={{ fontSize: 11, color: "#64748b", fontFamily: "var(--efd-mono)", marginTop: 3 }}>
                          {area.keyFiles.slice(0, 2).join(", ")}
                        </div>
                      ) : null}
                    </td>
                    <td>
                      <span
                        className={`ef-pill-badge ${
                          area.health === "broken"
                            ? "rose"
                            : area.health === "degraded"
                              ? "amber"
                              : area.health === "healthy"
                                ? "emerald"
                                : ""
                        }`}
                      >
                        {area.health.toUpperCase()}
                      </span>
                    </td>
                    <td style={{ color: "#cbd5e1" }}>
                      {area.fileCount} files · {area.symbolCount} {snapshot ? "symbols" : "tasks"}
                    </td>
                    <td><span className="ef-pill-badge indigo">{area.disposition}</span></td>
                    <td style={{ color: area.anomalies.length > 0 ? "#fde68a" : "#94a3b8" }}>
                      {area.anomalies.length === 0 ? "0 found" : `${String(area.anomalies.length)} found`}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
});
