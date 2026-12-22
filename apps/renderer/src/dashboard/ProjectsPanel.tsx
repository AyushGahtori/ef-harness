import { memo, useState } from "react";
import type { DaemonView } from "../shell/types.js";
import type { DashboardProjectRow } from "./types.js";

interface ProjectsPanelProps {
  readonly view: DaemonView;
  readonly projects: readonly DashboardProjectRow[];
  readonly onCommand: (command: string) => void;
  readonly onOpenProject?: (projectId: string) => void;
}

const STAGES = [
  "Discovery",
  "Spec",
  "Research",
  "Architecture",
  "Planning",
  "Plan Ready",
  "Building",
  "Verifying",
  "Complete",
] as const;

function stageIndexForPhase(phase: string): number {
  const p = phase.toLowerCase();
  if (p.includes("complete") || p.includes("done") || p.includes("ship")) return 8;
  if (p.includes("verif")) return 7;
  if (p.includes("build") || p.includes("cod")) return 6;
  if (p.includes("ready") || p.includes("preview") || p.includes("approv")) return 5;
  if (p.includes("plan")) return 4;
  if (p.includes("arch")) return 3;
  if (p.includes("research")) return 2;
  if (p.includes("spec")) return 1;
  return 0;
}

function relativeTime(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "—";
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 45) return "Just now";
  if (diffSec < 3600) return `${String(Math.floor(diffSec / 60))}m ago`;
  if (diffSec < 86400) return `${String(Math.floor(diffSec / 3600))}h ago`;
  return `${String(Math.floor(diffSec / 86400))}d ago`;
}

export const ProjectsPanel = memo(function ProjectsPanel({ view, projects, onCommand, onOpenProject }: ProjectsPanelProps) {
  const [subView, setSubView] = useState<"table" | "timeline">("table");
  const activeProjectId = view.projectInfo?.projectId ?? view.project.id;

  const rows: readonly DashboardProjectRow[] =
    projects.length > 0
      ? projects
      : [
          {
            projectId: activeProjectId,
            title: view.projectInfo?.title ?? view.project.name ?? activeProjectId,
            workspaceDir: view.projectInfo?.workspaceDir ?? "",
            phase: view.projectInfo?.phase ?? "Discovery",
            activeWorkers: view.workers.length,
            building: view.run === "running",
            foreground: true,
            needsYou: view.inbox.filter((i) => i.bucket === "needs-you" && i.unread).length,
            needsYouReasons: [],
            spentMicroUsd: view.spend.active.kind === "api" ? Math.round(view.spend.active.spentUsd * 1_000_000) : 0,
            lastActivityMs: Date.now(),
            paused: view.run === "paused",
          },
        ];

  const totalSpent = rows.reduce((sum, r) => sum + r.spentMicroUsd / 1_000_000, 0);
  const totalWorkers = rows.reduce((sum, r) => sum + r.activeWorkers, 0);
  const needsAttention = rows.filter((r) => r.needsYou > 0).length;

  return (
    <div className="ef-dash-panel" data-panel="projects">
      <div className="ef-sub-bar">
        <div>
          <h2 style={{ margin: 0, fontSize: 17, fontWeight: 700, color: "#fff" }}>
            All Projects · {rows.length} Registered
          </h2>
          <div style={{ fontSize: 12, color: "#94a3b8", marginTop: 3 }}>
            {rows.filter((r) => r.building).length} Active Builds · {needsAttention} Needs Attention · Total Spent: $
            {totalSpent.toFixed(2)} · {totalWorkers} Active Workers
          </div>
        </div>

        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <div className="ef-seg-group">
            <button type="button" className={`ef-seg-btn ${subView === "table" ? "active" : ""}`} onClick={() => setSubView("table")}>
              Table View
            </button>
            <button type="button" className={`ef-seg-btn ${subView === "timeline" ? "active" : ""}`} onClick={() => setSubView("timeline")}>
              Phase Timeline Matrix
            </button>
          </div>
          <button type="button" className="ef-btn" onClick={() => onCommand("projects:refresh")}>
            ↻ Refresh
          </button>
        </div>
      </div>

      {subView === "table" ? (
        <div className="ef-card" style={{ padding: 0, overflow: "hidden" }}>
          <table className="ef-table">
            <thead>
              <tr>
                <th>Project</th>
                <th>Phase</th>
                <th>Workers</th>
                <th>Needs You</th>
                <th>Spent</th>
                <th>Last Activity</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((proj) => {
                const isCurrent = proj.foreground || proj.projectId === activeProjectId;
                const spentUsd = (proj.spentMicroUsd / 1_000_000).toFixed(2);
                return (
                  <tr
                    key={proj.projectId}
                    style={
                      isCurrent
                        ? { background: "rgba(34, 211, 238, 0.06)", boxShadow: "inset 3px 0 0 #22d3ee" }
                        : undefined
                    }
                  >
                    <td>
                      <div style={{ fontWeight: 600, fontSize: 13, color: "#fff" }}>{proj.title}</div>
                      <div style={{ fontSize: 11, color: "#64748b", fontFamily: "var(--efd-mono)" }}>
                        {proj.workspaceDir || proj.projectId}
                      </div>
                    </td>
                    <td>
                      <span className={`ef-pill-badge ${proj.paused ? "amber" : proj.building ? "cyan" : "indigo"}`}>
                        {proj.paused ? "Paused" : proj.phase}
                      </span>
                    </td>
                    <td>{proj.activeWorkers > 0 ? `${String(proj.activeWorkers)} active` : <span style={{ color: "#64748b" }}>0</span>}</td>
                    <td title={proj.needsYouReasons.join("; ")}>
                      {proj.needsYou > 0 ? (
                        <span style={{ color: "#fbbf24", fontWeight: 600 }}>{proj.needsYou} pending</span>
                      ) : (
                        <span style={{ color: "#64748b" }}>None</span>
                      )}
                    </td>
                    <td style={{ fontWeight: 600, fontVariantNumeric: "tabular-nums" }}>${spentUsd}</td>
                    <td style={{ color: "#94a3b8", fontSize: 12 }}>{relativeTime(proj.lastActivityMs)}</td>
                    <td>
                      <div style={{ display: "flex", gap: 6 }}>
                        <button
                          type="button"
                          className={`ef-btn ${isCurrent ? "primary-cyan" : ""}`}
                          style={{ padding: "4px 9px", fontSize: 11.5 }}
                          onClick={() => {
                            if (onOpenProject) onOpenProject(proj.projectId);
                            else onCommand(`projects:open:${proj.projectId}`);
                          }}
                        >
                          {isCurrent ? "Active" : "Open"}
                        </button>
                        <button
                          type="button"
                          className={`ef-btn ${proj.building ? "amber" : ""}`}
                          style={{ padding: "4px 9px", fontSize: 11.5 }}
                          onClick={() => onCommand(`projects:${proj.building ? "pause" : "resume"}:${proj.projectId}`)}
                        >
                          {proj.building ? "Pause" : "Resume"}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="ef-card" style={{ overflowX: "auto" }}>
          <div className="ef-section-kicker">WORKSPACE — PHASE PROGRESSION MATRIX</div>
          <table className="ef-table" style={{ marginTop: 8 }}>
            <thead>
              <tr>
                <th style={{ minWidth: 150 }}>Project</th>
                {STAGES.map((stage) => (
                  <th key={stage} style={{ textAlign: "center" }}>{stage}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((proj) => {
                const idx = stageIndexForPhase(proj.phase);
                return (
                  <tr key={proj.projectId}>
                    <td>
                      <div style={{ fontWeight: 600, color: "#fff" }}>{proj.title}</div>
                      <div style={{ fontSize: 11, color: "#94a3b8" }}>
                        {proj.activeWorkers} workers · ${(proj.spentMicroUsd / 1_000_000).toFixed(2)}
                      </div>
                    </td>
                    {STAGES.map((stage, sIdx) => {
                      const passed = sIdx < idx;
                      const current = sIdx === idx;
                      return (
                        <td key={stage} style={{ textAlign: "center" }}>
                          <span
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              justifyContent: "center",
                              width: 18,
                              height: 18,
                              borderRadius: 99,
                              background: passed
                                ? "#34d399"
                                : current
                                  ? proj.paused
                                    ? "#fbbf24"
                                    : "#22d3ee"
                                  : "rgba(148,163,184,0.16)",
                              color: "#0b0e14",
                              fontSize: 10,
                              fontWeight: 700,
                            }}
                            title={`${proj.title}: ${stage}`}
                          >
                            {passed ? "✓" : current ? "●" : ""}
                          </span>
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
});
