import { Creature } from "../ocean/Ocean.js";
import { memo, useState } from "react";
import { ActionButton } from "./ActionButton.js";
import { ConfirmButton } from "./ConfirmButton.js";
import { control } from "../shell/controls.js";
import type { DashboardCommand } from "../shell/commands.js";
import type { DaemonView } from "../shell/types.js";

interface CombinationPanelProps {
  readonly view: DaemonView;
  readonly onCommand: (command: DashboardCommand) => void;
}

function radarPoint(index: number, total: number, radius: number, cx: number, cy: number): [number, number] {
  const angle = (Math.PI * 2 * index) / total - Math.PI / 2;
  return [cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius];
}

// The audit call returns only once it has looked, so "auditing" is a finished check nobody has planned fixes for.
const STATUS_WORDS: Record<string, string> = {
  auditing: "checked",
  planned: "fix list ready",
  running: "fixing",
  paused: "paused",
  completed: "fixes done",
  certified: "certified",
};

export const CombinationPanel = memo(function CombinationPanel({ view, onCommand }: CombinationPanelProps) {
  const [certView, setCertView] = useState(false);
  const snap = view.combination ?? null;
  const projectTitle = view.projectInfo?.title ?? view.project.name ?? "Project";

  const radar = snap?.radar ?? [];
  const chunks = snap?.chunks ?? [];
  const findings = snap?.findings ?? [];
  const cert = snap?.certificate ?? null;

  const cx = 130;
  const cy = 130;
  const maxR = 94;
  const checked = radar.filter((pt) => pt.status !== "unchecked").length;
  // A shape drawn through unchecked dimensions would read as a result, so it is drawn only when all were checked.
  const polygonPoints =
    radar.length >= 3 && checked === radar.length
      ? radar
          .map((pt, i) => {
            const [x, y] = radarPoint(i, radar.length, (Math.max(0, Math.min(100, pt.score)) / 100) * maxR, cx, cy);
            return `${x.toFixed(1)},${y.toFixed(1)}`;
          })
          .join(" ")
      : "";

  return (
    <div className="ef-dash-panel" data-panel="combination">
      <div className="ef-sub-bar">
        <span className={`ef-pill-badge ${snap?.status === "certified" ? "emerald" : "cyan"}`}>
          Launch-Readiness Audit · {snap ? `Status: ${STATUS_WORDS[snap.status] ?? snap.status}` : "Not run yet"}
        </span>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <ActionButton view={view} command="combination:start" onCommand={onCommand} className="ef-btn primary-cyan">
            ▶ Start Combination Audit
          </ActionButton>
          <ActionButton
            view={view}
            command="combination:export-handoff"
            onCommand={onCommand}
            disabled={!snap}
            title={snap ? "Writes the remaining work to a file" : "Run the audit first"}
          >
            ⬇ Export Cloud Handoff
          </ActionButton>
          <button
            type="button"
            className={`ef-btn ${certView ? "primary-emerald" : ""}`}
            onClick={() => setCertView((v) => !v)}
          >
            🏅 {cert ? "View Certificate" : "Launch Gate Status"}
          </button>
        </div>
      </div>

      <div className="ef-grid-3">
        {/* Left: Real 12-Point Audit Radar */}
        <div className="ef-card">
          <h3 className="ef-section-title">12-Point Audit Radar</h3>
          {radar.length === 0 ? (
            <div style={{ padding: "24px 8px", textAlign: "center", color: "var(--efd-text-muted)", fontSize: 14 }}>
              <Creature mood="asleep" />
              <br />
              No combination audit run yet for <strong>{projectTitle}</strong>. Start a Combination Audit after features land to score all 12 launch dimensions.
            </div>
          ) : (
            <>
              <svg viewBox="0 0 260 260" width="100%" style={{ maxWidth: 250, display: "block", margin: "0 auto 10px" }}>
                {[0.25, 0.5, 0.75, 1].map((ring) => (
                  <circle key={ring} cx={cx} cy={cy} r={maxR * ring} fill="none" stroke="var(--efd-border)" strokeWidth="1" />
                ))}
                {radar.map((pt, i) => {
                  const [x, y] = radarPoint(i, radar.length, maxR, cx, cy);
                  return <line key={pt.dimensionId} x1={cx} y1={cy} x2={x} y2={y} stroke="var(--efd-border)" strokeWidth="1" />;
                })}
                {polygonPoints ? (
                  <polygon points={polygonPoints} fill="rgba(34, 211, 238, 0.18)" stroke="var(--efd-cyan)" strokeWidth="2" />
                ) : null}
              </svg>
              <div style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 13 }}>
                {radar.map((pt, i) => (
                  <div key={pt.dimensionId} style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <span style={{ color: "var(--efd-text)" }}>{i + 1}. {pt.label}</span>
                    <span className={`ef-pill-badge ${pt.status === "pass" ? "emerald" : pt.status === "warn" ? "amber" : pt.status === "fail" ? "rose" : ""}`} style={{ padding: "1px 8px", fontSize: 13 }}>
                      {pt.status === "unchecked" ? "Not checked" : `${String(pt.score)}%`}
                    </span>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>

        {/* Middle: Real Fix Chunks Progress Ledger */}
        <div className="ef-card">
          <h3 className="ef-section-title">Fix Chunks Progress Ledger ({chunks.length})</h3>
          {chunks.length > 0 ? (
            <div className="ef-setting" style={{ marginBottom: 8 }}>
              <ActionButton view={view} command={control("combination.wave.start", { runId: snap!.runId, after: chunks.filter((chunk) => chunk.status === "completed").length })} onCommand={onCommand}>
                Mark next fix as in progress
              </ActionButton>
              <ActionButton view={view} command={control("combination.wave.pause", { runId: snap!.runId })} onCommand={onCommand} disabled={snap!.status !== "running"} title={snap!.status === "running" ? "" : "Nothing is in progress"}>
                Pause
              </ActionButton>
              <span className="ef-muted-line">This records progress. It does not start a worker.</span>
            </div>
          ) : null}
          {chunks.length === 0 ? (
            <p style={{ fontSize: 14, color: "var(--efd-text-muted)", margin: 0 }}>
              No audit fix chunks queued yet. When a combination audit identifies seam issues, fix chunks appear here with dependency ordering and token savings.
            </p>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 9 }}>
              {chunks.map((chunk) => {
                const glow = chunk.status === "completed" ? "glow-emerald" : chunk.status === "in_progress" ? "glow-indigo" : chunk.status === "blocked" ? "glow-rose" : "";
                return (
                  <div key={chunk.id} className={`ef-card ${glow}`} style={{ padding: "10px 12px" }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                      <strong style={{ fontSize: 14 }}>{chunk.id}: {chunk.title}</strong>
                      <span className="ef-pill-badge">{chunk.status}</span>
                    </div>
                    <div style={{ display: "flex", gap: 14, marginTop: 5, fontSize: 13, color: "var(--efd-text-muted)" }}>
                      <span>Deps: {chunk.dependsOn.join(", ") || "None"}</span>
                      <span>Saved: {chunk.tier0TokensSaved.toLocaleString()} tok</span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Right: Seam Inspector Findings & Certificate */}
        <div className="ef-card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <h3 className="ef-section-title" style={{ marginBottom: 4 }}>
            {certView ? "Launch Certificate" : `Seam Inspector Findings (${findings.length})`}
          </h3>

          {certView && cert ? (
            <div className="ef-card glow-emerald" style={{ textAlign: "center", padding: "20px 14px" }}>
              <div style={{ fontSize: 28 }}>🏅</div>
              <div style={{ fontWeight: 700, fontSize: 16, marginTop: 6 }}>CERTIFICATE OF LAUNCH</div>
              <div style={{ color: "var(--efd-emerald)", fontSize: 14, marginTop: 4 }}>{projectTitle}</div>
              <div style={{ fontSize: 13, fontFamily: "var(--efd-mono)", color: "var(--efd-text-muted)", marginTop: 10 }}>
                ID: {cert.certificateId}<br />
                Chunks: {cert.completedChunks}/{cert.totalChunks} · Blockers: {cert.unresolvedBlockers}<br />
                SHA256: {cert.digestSha256.slice(0, 16)}…
              </div>
            </div>
          ) : certView ? (
            <p style={{ fontSize: 14, color: "var(--efd-text-muted)", margin: 0 }}>No launch certificate yet.</p>
          ) : findings.length === 0 ? (
            <p style={{ fontSize: 14, color: "var(--efd-text-muted)", margin: 0 }}>
              {cert
                ? "All findings resolved. Click View Certificate above."
                : "No seam findings reported yet. Findings appear here during launch-readiness audit."}
            </p>
          ) : (
            findings.map((f) => (
              <div key={f.id} className={`ef-card ${f.severity === "blocker" || f.severity === "high" ? "glow-rose" : "glow-amber"}`} style={{ padding: "10px 12px" }}>
                <span className={`ef-pill-badge ${f.severity === "blocker" || f.severity === "high" ? "rose" : "amber"}`}>
                  {f.severity.toUpperCase()}
                </span>
                <div style={{ fontWeight: 600, fontSize: 14, marginTop: 5 }}>{f.title}</div>
                <div style={{ fontSize: 13, fontFamily: "var(--efd-mono)", color: "var(--efd-text-muted)", marginTop: 2 }}>
                  {f.filePath}{f.line !== null ? `:${String(f.line)}` : ""}
                </div>
                <div style={{ fontSize: 13, color: "var(--efd-text)", marginTop: 4 }}>{f.detail}</div>
                {f.resolved ? (
                  <div className="ef-muted-line">✓ Marked as solved</div>
                ) : (
                  <ConfirmButton
                    view={view}
                    command={control("combination.blocker.resolve", { runId: snap!.runId, findingId: f.id })}
                    onCommand={onCommand}
                    question={`Mark "${f.title}" as solved? EF does not check the code; it takes your word.`}
                    confirmLabel="Mark solved"
                  >
                    Mark as solved
                  </ConfirmButton>
                )}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
});
