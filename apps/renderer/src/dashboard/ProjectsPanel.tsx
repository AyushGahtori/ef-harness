import { EmptyPage, Sign } from "../ocean/Ocean.js";
import { memo, useState } from "react";
import type { DashboardCommand } from "../shell/commands.js";
import { projectStatus } from "../shell/run-status.js";
import { ProjectManage } from "./ProjectManage.js";
import type { DaemonView } from "../shell/types.js";
import type { DashboardProjectRow } from "./types.js";

interface ProjectsPanelProps {
  readonly view: DaemonView;
  readonly projects: readonly DashboardProjectRow[];
  readonly load: "loading" | "ok" | "failed";
  readonly onCommand: (command: DashboardCommand) => void;
  readonly onOpenProject?: (projectId: string) => void;
}

const STAGES = [
  ["discovery", "Discovery"],
  ["spec", "Spec"],
  ["research", "Research"],
  ["architecture", "Architecture"],
  ["planning", "Planning"],
  ["plan_ready", "Plan Ready"],
  ["building", "Building"],
  ["verifying", "Verifying"],
  ["complete", "Complete"],
] as const;

/** The stage a phase name is working on, or null when the phase does not say. */
const PHASE_STAGE: Readonly<Record<string, string>> = {
  discovering: "discovery",
  spec_expansion: "spec",
  research: "research",
  architecture: "architecture",
  planning: "planning",
  plan_preview: "plan_ready",
  building: "building",
  verifying: "verifying",
};

const WAITING_FOR: Readonly<Record<string, string>> = {
  question: "A question is waiting",
  plan_ready: "The plan is ready to review",
  build_paused: "The build is paused",
};

const money = (micro: number | null): string => (micro === null ? "—" : `$${(micro / 1_000_000).toFixed(2)}`);

function relativeTime(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "—";
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 45) return "Just now";
  if (diffSec < 3600) return `${String(Math.floor(diffSec / 60))}m ago`;
  if (diffSec < 86400) return `${String(Math.floor(diffSec / 3600))}h ago`;
  return `${String(Math.floor(diffSec / 86400))}d ago`;
}

export const ProjectsPanel = memo(function ProjectsPanel({ view, projects: rows, load, onCommand, onOpenProject }: ProjectsPanelProps) {
  const [subView, setSubView] = useState<"table" | "timeline">("table");
  const activeProjectId = view.projectInfo?.projectId ?? view.project.id;
  const spends = rows.filter((r) => r.spentMicroUsd !== null);
  const totalSpent = spends.length === 0 ? null : spends.reduce((sum, r) => sum + (r.spentMicroUsd ?? 0), 0);
  const totalWorkers = rows.reduce((sum, r) => sum + r.activeWorkers, 0);
  const needsAttention = rows.filter((r) => r.needsYou > 0).length;
  const open = (projectId: string) => {
    if (onOpenProject) onOpenProject(projectId);
    else onCommand(`projects:open:${projectId}`);
  };

  return (
    <div className="ef-dash-panel" data-panel="projects">
      <div className="ef-sub-bar">
        <div>
          <h2 style={{ margin: 0, fontSize: 17, fontWeight: 700, color: "var(--efd-text)" }}>
            All projects ({rows.length})
          </h2>
          <div style={{ fontSize: 13, color: "var(--efd-text-muted)", marginTop: 3 }}>
            {rows.filter((r) => r.building).length} building · {needsAttention} need you · Spent (open projects):{" "}
            {money(totalSpent)} · {totalWorkers} Active Workers
          </div>
        </div>

        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <div className="ef-seg-group">
            <button type="button" className={`ef-seg-btn ${subView === "table" ? "active" : ""}`} onClick={() => setSubView("table")}>
              Table View
            </button>
            <button type="button" className={`ef-seg-btn ${subView === "timeline" ? "active" : ""}`} onClick={() => setSubView("timeline")}>
              Timeline view
            </button>
          </div>
          <button type="button" className="ef-btn" onClick={() => onCommand("projects:refresh")}>
            ↻ Refresh
          </button>
        </div>
      </div>

      {load === "failed" ? (
        <div className="ef-card glow-amber" role="alert" style={{ marginBottom: 12, display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <span>Could not refresh. This list may be out of date.</span>
          <button type="button" className="ef-btn" onClick={() => onCommand("projects:refresh")}>Retry</button>
        </div>
      ) : null}
      {rows.length === 0 && load !== "loading" && load !== "failed" ? (
        <EmptyPage title="No projects yet." line="Tell EF in the chat what you want to build." />
      ) : rows.length === 0 ? (
        <div className="ef-card">{load === "failed" ? "The project list could not be loaded." : "Loading projects…"}</div>
      ) : subView === "table" ? (
        <div className="ef-card" style={{ padding: 0, overflow: "auto" }}>
          <table className="ef-table">
            <thead>
              <tr>
                <th>Project</th>
                <th>Status</th>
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
                const status = projectStatus(proj);
                const canResume = proj.phase === "paused" && !proj.building;
                const reason = proj.needsYouReasons.map((key) => WAITING_FOR[key] ?? key).join(" · ");
                return (
                  <tr
                    key={proj.projectId}
                    style={
                      isCurrent
                        ? { background: "rgba(34, 211, 238, 0.06)", boxShadow: "inset 3px 0 0 var(--efd-cyan)" }
                        : undefined
                    }
                  >
                    <td data-label="Project">
                      <div style={{ fontWeight: 600, fontSize: 14, color: "var(--efd-text)" }}>{proj.title}</div>
                      <div style={{ fontSize: 13, color: "var(--efd-text-muted)", fontFamily: "var(--efd-mono)", overflowWrap: "anywhere" }}>
                        {proj.workspaceDir || proj.projectId}
                      </div>
                    </td>
                    <td data-label="Status">
                      <span className={`ef-pill-badge ${status.tone === "amber" ? "amber" : status.tone === "red" ? "rose" : status.tone === "blue" ? "cyan" : status.tone === "green" ? "emerald" : ""}`}>
                        {status.label}
                      </span>
                    </td>
                    <td data-label="Workers">{proj.known ? proj.activeWorkers : "—"}</td>
                    <td data-label="Needs you">
                      {proj.needsYou > 0 ? (
                        <div style={{ color: "var(--efd-amber)", fontWeight: 600 }}>
                          <Sign name="waiting" /> {reason || `${String(proj.needsYou)} waiting`}
                          {proj.needsYouReasons.includes("question") || proj.needsYouReasons.includes("plan_ready") ? (
                            <button type="button" className="ef-btn" style={{ marginLeft: 8 }} onClick={() => open(proj.projectId)}>
                              {proj.needsYouReasons.includes("question") ? "Answer" : "Review"}
                            </button>
                          ) : null}
                        </div>
                      ) : (
                        <span style={{ color: "var(--efd-text-muted)" }}>{proj.known ? "Nothing" : "—"}</span>
                      )}
                    </td>
                    <td data-label="Spent" style={{ fontWeight: 600, fontVariantNumeric: "tabular-nums" }}>{money(proj.spentMicroUsd)}</td>
                    <td data-label="Last activity" style={{ color: "var(--efd-text-muted)", fontSize: 13 }}>{relativeTime(proj.lastActivityMs)}</td>
                    <td data-label="Actions">
                      <div style={{ display: "flex", gap: 6 }}>
                        <button type="button" className={`ef-btn ${isCurrent ? "primary-cyan" : ""}`} aria-current={isCurrent ? "true" : undefined} onClick={() => open(proj.projectId)}>
                          {isCurrent ? "Active" : "Open"}
                        </button>
                        {proj.building ? (
                          <button type="button" className="ef-btn amber" onClick={() => onCommand(`projects:pause:${proj.projectId}`)}>Pause</button>
                        ) : canResume ? (
                          <button type="button" className="ef-btn" onClick={() => onCommand(`projects:resume:${proj.projectId}`)}>Resume</button>
                        ) : null}
                      </div>
                      <ProjectManage view={view} project={proj} onCommand={onCommand} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="ef-card" style={{ overflowX: "auto" }}>
          <div className="ef-section-kicker">FINISHED STAGES</div>
          <table className="ef-table" style={{ marginTop: 8 }}>
            <thead>
              <tr>
                <th style={{ minWidth: 150 }}>Project</th>
                {STAGES.map(([key, label]) => (
                  <th key={key} style={{ textAlign: "center" }}>{label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((proj) => {
                const working = proj.phase === null ? undefined : PHASE_STAGE[proj.phase];
                return (
                  <tr key={proj.projectId}>
                    <td data-label="Project">
                      <div style={{ fontWeight: 600, color: "var(--efd-text)" }}>{proj.title}</div>
                      <div style={{ fontSize: 13, color: "var(--efd-text-muted)" }}>{projectStatus(proj).label}</div>
                    </td>
                    {STAGES.map(([key, label]) => {
                      const passed = proj.done.includes(key);
                      const current = !passed && key === working;
                      const state = passed ? "done" : current ? "current" : proj.known ? "not done" : "unknown";
                      return (
                        <td key={key} data-label={label} style={{ textAlign: "center" }}>
                          <span className={`ef-stage-dot ${passed ? "done" : current ? "current" : ""}`} role="img" aria-label={`${label}: ${state}`}>
                            {passed ? "✓" : current ? "●" : proj.known ? "○" : "—"}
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
