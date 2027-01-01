import { Creature } from "../ocean/Ocean.js";
import { memo, useEffect, useState, useSyncExternalStore } from "react";
import { CodingToolCard } from "./CodingToolCard.js";
import { ActionButton } from "./ActionButton.js";
import { ThemeSelect } from "./ThemeSelect.js";
import { codingToolStatus } from "./runtime-status.js";
import { modelCallStats } from "./diagnostics-stats.js";
import type { DashboardCommand } from "../shell/commands.js";
import type { ActivityStore } from "../shell/activity-store.js";
import type { DaemonView } from "../shell/types.js";

interface DiagnosticsPanelProps {
  readonly view: DaemonView;
  readonly projectCount: number;
  readonly activity: ActivityStore;
  readonly onCommand: (command: DashboardCommand) => void;
}

const MARK = { pass: "✓ Passed", warn: "! Warning", fail: "✗ Failed" } as const;
const TONE = { pass: "emerald", warn: "amber", fail: "rose" } as const;

const clock = (at: number | null | undefined): string =>
  typeof at === "number" ? new Date(at).toLocaleString([], { hour12: false }) : "—";

export const DiagnosticsPanel = memo(function DiagnosticsPanel({ view, projectCount, activity, onCommand }: DiagnosticsPanelProps) {
  const [level, setLevel] = useState<"info" | "warn" | "error">("info");
  const [search, setSearch] = useState("");
  const items = useSyncExternalStore(activity.subscribe, activity.snapshot, activity.snapshot);
  const stats = modelCallStats(items);
  const report = view.diagnostics ?? null;
  const offline = view.link?.offline === true;
  const tool = codingToolStatus(view.runtime ?? null);
  const logCommand = `diagnostics:log:${level}:${search}` as const;
  const logAction = view.actions?.[logCommand];
  const loadLog = () => onCommand(logCommand);
  // Checks and the log are read when the tab opens, and again when the connection comes back.
  useEffect(() => {
    if (!offline) {
      onCommand("diagnostics:check");
      onCommand("diagnostics:log:info:");
    }
  }, [offline, view.streamEpoch, onCommand]);
  const eventAt = activity.lastEventAt ?? view.link?.lastUpdateAtMs ?? null;

  return (
    <div className="ef-dash-panel" data-panel="diagnostics">
      <div className="ef-grid-2">
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <section className="ef-card">
            <h3 className="ef-section-title">EF backend</h3>
            <dl className="ef-facts">
              <dt>Connection</dt>
              <dd>{offline ? "Not connected" : view.link || report ? "Connected" : "—"}</dd>
              <dt>Running since</dt>
              <dd>{offline ? "—" : clock(report?.startedAt)}</dd>
              <dt>Last event</dt>
              <dd>{clock(eventAt)}</dd>
              <dt>Computer load</dt>
              <dd>{view.governor.level === "UNKNOWN" ? "Not measured while idle" : view.governor.level === "GREEN" ? "Normal" : `${view.governor.level === "RED" ? "Very high" : "High"}${view.governor.driver ? `: ${view.governor.driver}` : ""}`}</dd>
              <dt>Projects</dt>
              <dd>{projectCount}</dd>
              <dt>Project data</dt>
              <dd title={view.projectInfo?.stateDbPath ?? ""}>{view.projectInfo?.stateDbPath ?? "—"}</dd>
            </dl>
          </section>

          <section className="ef-card">
            <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              <h3 className="ef-section-title">Health check</h3>
              <ActionButton view={view} command="diagnostics:check" onCommand={onCommand}>Run health check</ActionButton>
            </div>
            <ul className="ef-check-list">
              {(report?.checks ?? []).map((check) => (
                <li key={check.id}>
                  <span className={`ef-pill-badge ${TONE[check.status]}`}>{MARK[check.status]}</span> <strong>{check.name}</strong>
                  <div className="ef-muted-line">{check.detail}</div>
                  {check.fix.map((fix) => (
                    <div key={fix} className="ef-fix-line">Fix: {fix}</div>
                  ))}
                </li>
              ))}
              <li>
                <span className={`ef-pill-badge ${tool.tone === "grey" ? "" : tool.tone}`}>{tool.badge}</span> <strong>Coding tool</strong>
                <div className="ef-muted-line">{tool.headline}</div>
                <ActionButton view={view} command="runtime-probe" onCommand={onCommand}>Check coding tool</ActionButton>
              </li>
            </ul>
            <div className="ef-muted-line">{report?.checkedAt ? `Last checked ${clock(report.checkedAt)}` : "Not checked yet"}</div>
          </section>

          <CodingToolCard view={view} />

          <section className="ef-card">
            <h3 className="ef-section-title">Model calls</h3>
            <dl className="ef-facts">
              <dt>Success rate</dt>
              <dd>{stats.successPercent === null ? "—" : `${String(stats.successPercent)}% of ${String(stats.finished)} finished`}</dd>
              <dt>Failed</dt>
              <dd>{stats.finished === 0 ? "—" : stats.failed}</dd>
              <dt>Answers rejected</dt>
              <dd>{stats.finished === 0 ? "—" : stats.rejected}</dd>
            </dl>
          </section>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <section className="ef-card">
            <h3 className="ef-section-title">Backend log</h3>
            <form
              className="ef-log-bar"
              onSubmit={(event) => {
                event.preventDefault();
                loadLog();
              }}
            >
              <ThemeSelect
                aria-label="Lowest level to show"
                value={level}
                options={[
                  { value: "info", label: "All lines" },
                  { value: "warn", label: "Warnings and errors" },
                  { value: "error", label: "Errors only" },
                ]}
                onChange={(val) => setLevel(val as typeof level)}
              />
              <input className="ef-input" aria-label="Search the log" placeholder="Search" value={search} onChange={(event) => setSearch(event.target.value)} />
              <button type="submit" className="ef-btn" disabled={offline || logAction?.status === "working"}>Show</button>
            </form>
            {logAction?.status === "failed" ? <div className="ef-fix-line" role="alert">{logAction.message}</div> : null}
            <div className="ef-code-box" style={{ maxHeight: 340, overflowY: "auto" }}>
              {report?.log === undefined ? (
                <div className="ef-with-creature"><Creature mood="asleep" size={36} /><div>Not loaded yet.</div></div>
              ) : report.log.length === 0 ? (
                <div className="ef-with-creature"><Creature mood="asleep" size={36} /><div>No log lines match.</div></div>
              ) : (
                report.log.map((line, index) => (
                  <div key={index} style={{ padding: "2px 0" }}>
                    <span style={{ color: "var(--efd-text-muted)" }}>{line.at === null ? "—" : new Date(line.at).toLocaleTimeString([], { hour12: false })}</span>{" "}
                    <strong className={`ef-log-level ${line.level}`}>{line.level}</strong> {line.text}
                  </div>
                ))
              )}
            </div>
          </section>

          <section className="ef-card">
            <h3 className="ef-section-title">Export for support</h3>
            <p className="ef-muted-line">Saves a zip on this computer with: your Windows, memory and processor kind, the EF version, the result of the health check, and the recent backend log. Keys, your user name and the computer name are removed. Your project files are not in it. Nothing is sent anywhere.</p>
            <ActionButton view={view} command="diagnostics:preview" onCommand={onCommand}>Preview support file</ActionButton>
            {report?.preview ? (
              <>
                {report.preview.files.map((file) => (
                  <details key={file.name}>
                    <summary>{file.name} · {Math.max(1, Math.round(file.byteLength / 1024))} KB</summary>
                    <pre className="ef-code-box" style={{ maxHeight: 220, overflow: "auto", whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{file.text}</pre>
                  </details>
                ))}
                <ActionButton view={view} command="diagnostics:export" onCommand={onCommand} className="ef-btn primary">Save diagnostics bundle</ActionButton>
              </>
            ) : null}
            {report?.bundlePath ? <div className="ef-muted-line" style={{ overflowWrap: "anywhere" }}>Saved to {report.bundlePath}</div> : null}
          </section>
        </div>
      </div>
    </div>
  );
});
