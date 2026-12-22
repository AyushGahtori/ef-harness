import { memo, useMemo, useState } from "react";
import type { DaemonView } from "../shell/types.js";
import { parseArchitecturePayload } from "../canvas/graph/daemon-architecture-repo.js";
import { isOpenDecisionNode } from "../canvas/categories.js";

interface SpecPlanPanelProps {
  readonly view: DaemonView;
  readonly onCommand: (command: string) => void;
}

export const SpecPlanPanel = memo(function SpecPlanPanel({ view, onCommand }: SpecPlanPanelProps) {
  const [subView, setSubView] = useState<"overview" | "diagnostics">("overview");
  const plan = view.plan ?? null;
  const preview = view.planPreview ?? null;
  const arch = useMemo(() => parseArchitecturePayload(view.architecture ?? null), [view.architecture]);

  const tasks = useMemo(() => {
    if (plan && plan.tasks.length > 0) return plan.tasks;
    return (arch?.nodes ?? [])
      .filter((n) => n.kind === "task")
      .map((n) => ({
        taskId: n.id,
        band: "wave1" as const,
        title: n.title || n.id,
        featureId: n.feature ?? "Core",
        level: "Mid",
        writeScope: [] as readonly string[],
      }));
  }, [plan, arch]);

  const features = useMemo(() => {
    if (plan && plan.features.length > 0) {
      return plan.features.map((f) => ({
        id: f.id,
        title: f.title,
        summary: f.dependsOn.length > 0 ? `Depends on: ${f.dependsOn.join(", ")}` : "Independent feature",
        taskCount: tasks.filter((t) => t.featureId === f.id).length,
      }));
    }
    const archFeatures = (arch?.nodes ?? []).filter((n) => n.kind === "feature");
    return archFeatures.map((f) => ({
      id: f.id,
      title: f.title || f.id,
      summary: f.text?.slice(0, 90) || "Architecture feature",
      taskCount: tasks.filter((t) => t.featureId === f.id).length,
    }));
  }, [plan, arch, tasks]);

  const openQuestions = useMemo(() => (arch?.nodes ?? []).filter(isOpenDecisionNode), [arch]);
  const exportedFiles = plan?.exportedFiles ?? [];
  const invalidChecks = useMemo(() => {
    const rawPreview = preview?.preview as { invalidChecks?: readonly { checkId: string; entryPoint: string; reason: string }[] } | null | undefined;
    return Array.isArray(rawPreview?.invalidChecks) ? rawPreview.invalidChecks : [];
  }, [preview]);

  const currentPreset = preview?.preset ?? "Balanced";
  const taskCount = preview?.available ? preview.taskCount : tasks.length;
  const peakWorkers = preview?.peakWorkers ?? null;
  const estimatedCost = preview?.plannedCostLabel ?? (taskCount > 0 ? "Pending forecast" : "—");
  const wallClock = preview?.wallClockLabel ?? "—";
  const paperworkCap = preview?.paperworkCapPercent !== null && preview?.paperworkCapPercent !== undefined
    ? `${String(preview.paperworkCapPercent)}%`
    : "—";
  const crewCounts = preview?.estimatedCrewCounts ?? {};
  const approved =
    (preview?.approved === true && !preview?.waitingForExplicitStart) ||
    view.projectInfo?.phase === "building" ||
    view.buildActivity?.running === true;
  const needsSandboxOptIn =
    !approved &&
    view.sandboxStatus?.tier === "none" &&
    !view.sandboxStatus.unsandboxedOptIn;
  const planRejected = plan?.status === "rejected";
  const planRunning = plan?.status === "running";
  const traceabilityPassed = plan?.traceabilityPassed ?? null;
  const projectTitle = view.projectInfo?.title ?? view.project.name ?? "Project";

  const statusTone = planRejected
    ? "rose"
    : planRunning
      ? "cyan"
      : invalidChecks.length > 0 || traceabilityPassed === false
        ? "amber"
        : preview?.available
          ? "emerald"
          : "indigo";

  const statusText = planRejected
    ? `Planning failed (${plan.stage})`
    : planRunning
      ? `Planning in progress (${plan.stage})…`
      : approved
        ? "Approved · Build active"
        : preview?.available
          ? "Plan Ready · Pending Approval"
          : "Discovery / Planning";

  return (
    <div className="ef-dash-panel" data-panel="spec-plan">
      <div className="ef-sub-bar">
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <div className="ef-seg-group">
            <button
              type="button"
              className={`ef-seg-btn ${subView === "overview" ? "active" : ""}`}
              aria-pressed={subView === "overview"}
              onClick={() => setSubView("overview")}
            >
              Plan Preview &amp; Cost
            </button>
            <button
              type="button"
              className={`ef-seg-btn ${subView === "diagnostics" ? "active" : ""}`}
              aria-pressed={subView === "diagnostics"}
              onClick={() => setSubView("diagnostics")}
            >
              Planning Diagnostics
              {invalidChecks.length > 0 || planRejected ? ` (${String(Math.max(invalidChecks.length, 1))})` : ""}
            </button>
          </div>
          <span className={`ef-pill-badge ${statusTone}`}>
            <span className={`ef-dot-live ${statusTone === "emerald" ? "" : statusTone}`} />
            {statusText}
          </span>
        </div>

        {planRejected ? (
          <button type="button" className="ef-btn amber" onClick={() => onCommand("plan-retry")}>
            ↻ Retry Planning
          </button>
        ) : null}
      </div>

      {subView === "overview" ? (
        <>
          {/* Live Status Banner */}
          <div
            className={`ef-card ${
              planRejected ? "glow-rose" : invalidChecks.length > 0 ? "glow-amber" : preview?.available ? "glow-emerald" : "glow-indigo"
            }`}
            style={{ marginBottom: 14, padding: "11px 15px", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}
          >
            <div style={{ fontSize: 13 }}>
              {planRejected ? (
                <>
                  <strong style={{ color: "#fda4af" }}>Planning interrupted ({plan.stage}):</strong>{" "}
                  {plan.error ?? "Review diagnostics and retry planning."}
                </>
              ) : planRunning ? (
                <>
                  <strong style={{ color: "#67e8f9" }}>Planning running ({plan.stage}):</strong>{" "}
                  Generating architecture, feature plans, and verification checks for "{projectTitle}"…
                </>
              ) : preview?.available ? (
                <>
                  <strong style={{ color: "#6ee7b7" }}>Ready to build:</strong>{" "}
                  {preview.message || `${String(taskCount)} tasks planned for "${projectTitle}".`}
                </>
              ) : (
                <>
                  <strong>Awaiting plan preview:</strong> Finish discovery in chat to compile the plan for "{projectTitle}".
                </>
              )}
            </div>
          </div>

          <div className="ef-grid-2">
            {/* Left Card: Live Plan Preview & Cost */}
            <div className="ef-card">
              <div className="ef-section-kicker">PLAN PREVIEW &amp; COST</div>
              <h2 className="ef-section-title" style={{ fontSize: 17 }}>
                {projectTitle} · {view.projectInfo?.workItemId ?? "Active Plan"}
              </h2>

              <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 10, marginBottom: 14 }}>
                <div className="ef-kpi-card">
                  <div className="ef-kpi-val">{taskCount}</div>
                  <div className="ef-kpi-label">Tasks</div>
                  <div className="ef-kpi-sub">Compiled work units</div>
                </div>
                <div className="ef-kpi-card">
                  <div className="ef-kpi-val">{peakWorkers === null ? "—" : peakWorkers}</div>
                  <div className="ef-kpi-label">Peak Workers</div>
                  <div className="ef-kpi-sub">Max concurrency</div>
                </div>
                <div className="ef-kpi-card">
                  <div className="ef-kpi-val" style={{ fontSize: estimatedCost.length > 8 ? 15 : 22 }}>{estimatedCost}</div>
                  <div className="ef-kpi-label">Planned Cost</div>
                  <div className="ef-kpi-sub">Model forecast</div>
                </div>
                <div className="ef-kpi-card">
                  <div className="ef-kpi-val" style={{ fontSize: wallClock.length > 8 ? 16 : 22 }}>{wallClock}</div>
                  <div className="ef-kpi-label">Wall Clock</div>
                  <div className="ef-kpi-sub">Est. duration</div>
                </div>
                <div className="ef-kpi-card">
                  <div className="ef-kpi-val">{paperworkCap}</div>
                  <div className="ef-kpi-label">Paperwork Cap</div>
                  <div className="ef-kpi-sub">Planning ratio</div>
                </div>
                <div className="ef-kpi-card">
                  <div className="ef-kpi-val">{features.length}</div>
                  <div className="ef-kpi-label">Features</div>
                  <div className="ef-kpi-sub">Feature modules</div>
                </div>
              </div>

              {Object.keys(crewCounts).length > 0 ? (
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 14 }}>
                  {Object.entries(crewCounts)
                    .filter(([, count]) => count > 0)
                    .map(([level, count]) => (
                      <span key={level} className="ef-pill-badge indigo">
                        {level}: {count}
                      </span>
                    ))}
                </div>
              ) : null}

              <div className="ef-section-kicker">Crew Presets</div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 8, marginBottom: 14 }}>
                {[
                  { id: "Fastest", sub: "Max parallelism" },
                  { id: "Balanced", sub: "Recommended" },
                  { id: "Cheapest", sub: "Lowest spend" },
                ].map((preset) => {
                  const active = currentPreset.toLowerCase() === preset.id.toLowerCase();
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      className={`ef-card ${active ? "glow-indigo" : ""}`}
                      style={{ textAlign: "left", padding: "9px 11px", cursor: "pointer" }}
                      onClick={() => onCommand(`plan-preset:${preset.id}`)}
                    >
                      <div style={{ fontSize: 12.5, fontWeight: 600, color: "#fff" }}>{preset.id}</div>
                      <div style={{ fontSize: 11, color: "#94a3b8", marginTop: 2 }}>{preset.sub}</div>
                    </button>
                  );
                })}
              </div>

              <div
                className={`ef-card ${
                  traceabilityPassed === false || invalidChecks.length > 0
                    ? "glow-amber"
                    : traceabilityPassed === true
                      ? "glow-emerald"
                      : ""
                }`}
                style={{ padding: "11px 13px", marginBottom: 14 }}
              >
                <div style={{ fontWeight: 600, fontSize: 12.5, color: traceabilityPassed === false ? "#fde68a" : "#6ee7b7" }}>
                  {traceabilityPassed === true
                    ? "✓ Traceability Verified"
                    : traceabilityPassed === false
                      ? "⚠ Traceability Gaps Block Build"
                      : "Traceability Pending Compilation"}
                </div>
                <div style={{ fontSize: 12, color: "#94a3b8", marginTop: 3 }}>
                  {invalidChecks.length > 0
                    ? `${String(invalidChecks.length)} check(s) need file path resolution — view Diagnostics.`
                    : traceabilityPassed === true
                      ? "Every requirement has a scoped task and independent check."
                      : "Traceability checks run once all feature plans finish compiling."}
                </div>
              </div>

              {needsSandboxOptIn ? (
                <div className="ef-card glow-amber" style={{ padding: "10px 12px", marginBottom: 12 }}>
                  <div style={{ fontSize: 12, color: "#fde68a", marginBottom: 8 }}>
                    No isolated container sandbox detected on Windows host. Enable unsandboxed local execution to start:
                  </div>
                  <button type="button" className="ef-btn amber" onClick={() => onCommand("sandbox-opt-in")}>
                    Allow Unsandboxed Build (Local Dev)
                  </button>
                </div>
              ) : null}

              <button
                type="button"
                className="ef-btn primary-emerald"
                disabled={approved || needsSandboxOptIn || !preview?.available}
                style={{ width: "100%", padding: "11px 16px", fontSize: 13.5 }}
                onClick={() => onCommand("plan-approve-start")}
              >
                {approved
                  ? "✓ Build Approved & Running"
                  : `▶ START BUILD — Approve & Execute ${String(taskCount)} Tasks`}
              </button>

              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  marginTop: 10,
                  padding: "9px 11px",
                  borderRadius: 9,
                  background: "#0d1119",
                  border: "1px solid rgba(148,163,184,0.14)",
                  fontSize: 12,
                  color: "#cbd5e1",
                }}
              >
                <span>
                  🛡 Sandbox tier: <strong>{view.sandboxStatus?.tier ?? "host-worktree"}</strong>
                  {view.sandboxStatus?.unsandboxedOptIn ? " (local opt-in enabled)" : ""}
                </span>
                {view.sandboxStatus?.tier === "none" && !view.sandboxStatus.unsandboxedOptIn ? (
                  <button type="button" className="ef-btn" style={{ padding: "3px 9px", fontSize: 11 }} onClick={() => onCommand("sandbox-opt-in")}>
                    Enable
                  </button>
                ) : null}
              </div>
            </div>

            {/* Right Card: Feature Breakdown, First Tasks & Exported Files */}
            <div className="ef-card">
              <div className="ef-section-kicker">FEATURE BREAKDOWN &amp; TRACEABILITY</div>
              <h3 className="ef-section-title">Planned Features ({features.length})</h3>

              <div style={{ display: "flex", flexDirection: "column", gap: 7, marginBottom: 16 }}>
                {features.length === 0 ? (
                  <p style={{ fontSize: 12.5, color: "#94a3b8", margin: 0 }}>No features compiled yet.</p>
                ) : (
                  features.map((feat) => (
                    <div
                      key={feat.id}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 10,
                        padding: "9px 11px",
                        borderRadius: 9,
                        background: "#0d1119",
                        border: "1px solid rgba(148,163,184,0.1)",
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 12.5, fontWeight: 600, color: "#eef2ff" }}>{feat.title}</div>
                        <div style={{ fontSize: 11.5, color: "#94a3b8", marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {feat.summary}
                        </div>
                      </div>
                      <span className="ef-pill-badge">{feat.taskCount} tasks</span>
                    </div>
                  ))
                )}
              </div>

              <div className="ef-section-kicker">First Tasks Sequence ({tasks.length} total)</div>
              <div className="ef-code-box" style={{ marginTop: 6, maxHeight: 190, overflowY: "auto" }}>
                {tasks.length === 0
                  ? "No compiled tasks yet."
                  : tasks.slice(0, 12).map((t, idx) => {
                      const scope = t.writeScope.length > 0 ? t.writeScope.join(", ") : "scoped files";
                      return (
                        <div key={t.taskId} style={{ padding: "2px 0" }}>
                          <span style={{ color: "#67e8f9" }}>{String(idx + 1).padStart(2, "0")}</span>{" "}
                          <span style={{ color: "#a5b4fc" }}>[{t.level}]</span>{" "}
                          <strong>{t.title}</strong>{" "}
                          <span style={{ color: "#64748b" }}>→ {scope}</span>
                        </div>
                      );
                    })}
              </div>

              {exportedFiles.length > 0 ? (
                <div style={{ marginTop: 12 }}>
                  <div className="ef-section-kicker">Exported Plan Artifacts ({exportedFiles.length})</div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 5, marginTop: 4 }}>
                    {exportedFiles.slice(0, 8).map((file) => (
                      <span key={file} className="ef-pill-badge" style={{ fontFamily: "var(--efd-mono)", fontSize: 10.5 }}>
                        {file}
                      </span>
                    ))}
                  </div>
                </div>
              ) : null}
            </div>
          </div>
        </>
      ) : (
        <div className="ef-grid-2">
          <div className="ef-card">
            <div className="ef-section-kicker">TRACEABILITY AUDIT</div>
            <h3 className="ef-section-title">Requirements &amp; Check Diagnostics</h3>
            {planRejected ? (
              <div className="ef-card glow-rose" style={{ marginBottom: 12, padding: 12 }}>
                <div style={{ fontWeight: 600, color: "#fda4af", fontSize: 12.5 }}>Planning Failure ({plan.stage})</div>
                <div style={{ fontSize: 12, color: "#fecdd3", marginTop: 4 }}>{plan.error ?? "Unknown planning failure"}</div>
              </div>
            ) : null}
            {invalidChecks.length > 0 ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 12 }}>
                {invalidChecks.map((gap) => (
                  <div key={gap.checkId} className="ef-card glow-amber" style={{ padding: 10 }}>
                    <strong style={{ fontSize: 12.5, color: "#fde68a" }}>{gap.checkId}</strong>
                    <div style={{ fontSize: 12, color: "#cbd5e1", marginTop: 3 }}>{gap.reason}</div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="ef-card glow-emerald" style={{ padding: 12, fontSize: 12.5, color: "#6ee7b7", marginBottom: 12 }}>
                ✓ All active unit checks pass entry-point validation.
              </div>
            )}
            <div style={{ display: "flex", gap: 8 }}>
              <button type="button" className="ef-btn amber" onClick={() => onCommand("plan-retry")}>
                ↻ Retry Planning
              </button>
              <button type="button" className="ef-btn" onClick={() => setSubView("overview")}>
                Back to Plan Preview
              </button>
            </div>
          </div>

          <div className="ef-card">
            <div className="ef-section-kicker">UNSETTLED QUESTIONS ({openQuestions.length})</div>
            <h3 className="ef-section-title">Open Decisions</h3>
            {openQuestions.length === 0 ? (
              <div className="ef-card glow-emerald" style={{ padding: 12, fontSize: 12.5, color: "#6ee7b7" }}>
                No unsettled questions blocking this plan.
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
                {openQuestions.slice(0, 8).map((q) => (
                  <div
                    key={q.id}
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      padding: "8px 11px",
                      borderRadius: 8,
                      background: "#0d1119",
                      border: "1px solid rgba(251,191,36,0.28)",
                      fontSize: 12.5,
                    }}
                  >
                    <span>{q.title || q.id}</span>
                    <span className="ef-pill-badge amber">Open</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
});
