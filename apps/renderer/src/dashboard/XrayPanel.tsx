import { EmptyPage } from "../ocean/Ocean.js";
import { memo, useMemo, useState, useSyncExternalStore } from "react";
import { SCAN_TEXT } from "@ef-harness/shared-contracts/activity-text.js";
import { ActionButton } from "./ActionButton.js";
import { boardModel } from "./board-cards.js";
import type { DashboardCommand } from "../shell/commands.js";
import type { ActivityStore } from "../shell/activity-store.js";
import type { DaemonView } from "../shell/types.js";
import { parseArchitecturePayload } from "../canvas/graph/daemon-architecture-repo.js";

interface XrayPanelProps {
  readonly view: DaemonView;
  readonly activity: ActivityStore;
  readonly onCommand: (command: DashboardCommand) => void;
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

const SCAN_LINES = new Set<string>(Object.values(SCAN_TEXT));

export const XrayPanel = memo(function XrayPanel({ view, activity, onCommand, onSelectCanvas }: XrayPanelProps) {
  const items = useSyncExternalStore(activity.subscribe, activity.snapshot, activity.snapshot);
  const scanning = [...items].reverse().find((item) => SCAN_LINES.has(item.text))?.text === SCAN_TEXT.started;
  // The newest line about the scan is the step it is on.
  const scanStep = scanning ? [...items].reverse().find((item) => item.stage === "audit")?.text : undefined;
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
        disposition: "Planned",
        anomalies: [],
      };
    })
    // A part with nothing in it yet says nothing.
    .filter((area) => area.fileCount > 0 || area.symbolCount > 0);
  }, [snapshot, arch, view.plan]);

  const healthyCount = snapshot ? snapshot.summary.healthy : areas.filter((a) => a.health === "healthy").length;
  const degradedCount = snapshot ? snapshot.summary.degraded : areas.filter((a) => a.health === "degraded").length;
  const brokenCount = snapshot ? snapshot.summary.broken : areas.filter((a) => a.health === "broken").length;
  const totalAnomalies = snapshot ? snapshot.summary.totalAnomalies : areas.reduce((s, a) => s + a.anomalies.length, 0);
  const hasCode =
    snapshot !== null || (view.liveActivity?.createdFiles.length ?? 0) > 0 || boardModel(view).cards.some((card) => card.lane === "Done");
  const selectedArea = areas.find((a) => a.id === selectedAreaId) ?? null;

  return (
    <div className="ef-dash-panel" data-panel="xray">
      <div className="ef-sub-bar">
        <span className={`ef-pill-badge ${snapshot ? "emerald" : ""}`}>
          {snapshot ? `Scanned at commit ${snapshot.commitSha.slice(0, 10)}` : "This project has not been scanned. These are the planned parts."}
        </span>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {scanning ? (
            <>
              <span role="status" style={{ fontSize: 14 }}>{scanStep ?? "Scanning your code…"}</span>
              <ActionButton view={view} command="xray:cancel" onCommand={onCommand}>Cancel scan</ActionButton>
            </>
          ) : hasCode ? (
            <ActionButton view={view} command="xray:scan" onCommand={onCommand}>{snapshot ? "Scan again" : "Scan now"}</ActionButton>
          ) : null}
          <button type="button" className="ef-btn" onClick={onSelectCanvas}>
            Open Architecture Canvas
          </button>
        </div>
      </div>

      {snapshot ? (
        <div className="ef-grid-5" style={{ marginBottom: 14 }}>
          <div className="ef-card">
            <div className="ef-kpi-val">{areas.length}</div>
            <div className="ef-kpi-label">App Areas</div>
          </div>
          <div className="ef-card glow-emerald">
            <div className="ef-kpi-val" style={{ color: "var(--efd-emerald)" }}>{healthyCount}</div>
            <div className="ef-kpi-label">Healthy</div>
          </div>
          <div className="ef-card glow-amber">
            <div className="ef-kpi-val" style={{ color: "var(--efd-amber)" }}>{degradedCount}</div>
            <div className="ef-kpi-label">Degraded</div>
          </div>
          <div className="ef-card glow-rose">
            <div className="ef-kpi-val" style={{ color: "var(--efd-rose)" }}>{brokenCount}</div>
            <div className="ef-kpi-label">Broken</div>
          </div>
          <div className="ef-card">
            <div className="ef-kpi-val">{totalAnomalies}</div>
            <div className="ef-kpi-label">Problems found</div>
          </div>
        </div>
      ) : null}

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
              {!snapshot ? (
                <div className="ef-muted-line">Not scanned yet, so there is nothing to report about this part.</div>
              ) : selectedArea.anomalies.length === 0 ? (
                <div className="ef-card glow-emerald" style={{ padding: 12, fontSize: 14, color: "var(--efd-emerald)" }}>
                  0 anomalies recorded for {selectedArea.name}. Disposition: {selectedArea.disposition}.
                </div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {selectedArea.anomalies.map((an, idx) => (
                    <div key={idx} className={`ef-card ${an.severity === "high" ? "glow-rose" : "glow-amber"}`} style={{ padding: 11 }}>
                      <span className={`ef-pill-badge ${an.severity === "high" ? "rose" : "amber"}`}>{an.severity.toUpperCase()}</span>
                      <div style={{ marginTop: 6, fontSize: 14 }}>{an.message}</div>
                      {an.path ? <div style={{ fontSize: 13, color: "var(--efd-text-muted)", fontFamily: "var(--efd-mono)", marginTop: 3 }}>{an.path}</div> : null}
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
                {snapshot ? <th>Health</th> : null}
                <th>Size</th>
                {snapshot ? <th>Disposition</th> : null}
                {snapshot ? <th>Anomalies</th> : null}
              </tr>
            </thead>
            <tbody>
              {areas.length === 0 ? (
                <tr>
                  <td colSpan={snapshot ? 5 : 2} style={{ textAlign: "center", color: "var(--efd-text-muted)", padding: 28 }}>
                    <EmptyPage compact title={snapshot ? "The scan found no parts." : "No planned parts with files or tasks yet."} />
                  </td>
                </tr>
              ) : (
                areas.map((area) => (
                  <tr key={area.id} style={{ cursor: "pointer" }} onClick={() => setSelectedAreaId(area.id)}>
                    <td>
                      <button type="button" className="ef-task-link" style={{ fontWeight: 600 }} onClick={() => setSelectedAreaId(area.id)}>{area.name}</button>
                      {area.keyFiles.length > 0 ? (
                        <div style={{ fontSize: 13, color: "var(--efd-text-dim)", fontFamily: "var(--efd-mono)", marginTop: 3 }}>
                          {area.keyFiles.slice(0, 2).join(", ")}
                        </div>
                      ) : null}
                    </td>
                    {snapshot ? (
                      <td>
                        <span className={`ef-pill-badge ${area.health === "broken" ? "rose" : area.health === "degraded" ? "amber" : area.health === "healthy" ? "emerald" : ""}`}>
                          {area.health.toUpperCase()}
                        </span>
                      </td>
                    ) : null}
                    <td style={{ color: "var(--efd-text)" }}>
                      {area.fileCount} files · {area.symbolCount} {snapshot ? "symbols" : "tasks"}
                    </td>
                    {snapshot ? <td><span className="ef-pill-badge indigo">{area.disposition}</span></td> : null}
                    {snapshot ? (
                      <td style={{ color: area.anomalies.length > 0 ? "var(--efd-amber)" : "var(--efd-text-muted)" }}>
                        {area.anomalies.length === 0 ? "0 found" : `${String(area.anomalies.length)} found`}
                      </td>
                    ) : null}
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
