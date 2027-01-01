import { PLAN_ONLY_TEXT } from "../shell/run-status.js";
import { memo, useEffect, useMemo, useState } from "react";
import { ActionButton } from "./ActionButton.js";
import { BudgetField, dollars as money } from "./BudgetField.js";
import { planChecks } from "./plan-checks.js";
import { PlanControls, PlanWarnings } from "./PlanControls.js";
import { EarlierVersions, StartBuildButtons, StopPlanningButton } from "./RecoveryControls.js";
import type { DashboardCommand } from "../shell/commands.js";
import type { DaemonView } from "../shell/types.js";
import { parseArchitecturePayload } from "../canvas/graph/daemon-architecture-repo.js";
import { isOpenDecisionNode } from "../canvas/categories.js";

import { ErrorCard } from "./ErrorCard.js";
import { Creature, Sign } from "../ocean/Ocean.js";
import { OwnerNotes } from "./PlanNotes.js";
import { Product, ReviewNotes } from "./PlanProduct.js";
import type { CenterTabId } from "../shell/types.js";

interface SpecPlanPanelProps {
  readonly view: DaemonView;
  readonly onCommand: (command: DashboardCommand) => void;
  readonly onOpenCanvas: () => void;
  readonly onSelectTab: (tab: CenterTabId) => void;
}

export const SpecPlanPanel = memo(function SpecPlanPanel({ view, onCommand, onOpenCanvas, onSelectTab }: SpecPlanPanelProps) {
  const [subView, setSubView] = useState<"overview" | "diagnostics">("overview");
  const plan = view.plan ?? null;
  const preview = view.planPreview ?? null;
  const arch = useMemo(() => parseArchitecturePayload(view.architecture ?? null), [view.architecture]);

  // Only the compiled plan has tasks. Before it exists nothing is guessed from the architecture.
  const tasks = useMemo(() => plan?.tasks ?? [], [plan]);
  const architectureParts = arch?.nodes.length ?? 0;

  const features = useMemo(
    () =>
      (plan?.features ?? []).map((f) => ({
        id: f.id,
        title: f.title,
        summary: f.dependsOn.length > 0 ? `Depends on: ${f.dependsOn.join(", ")}` : "Independent feature",
        taskCount: tasks.filter((t) => t.featureId === f.id).length,
      })),
    [plan, tasks],
  );

  const openQuestions = useMemo(() => (arch?.nodes ?? []).filter(isOpenDecisionNode), [arch]);
  const exportedFiles = plan?.exportedFiles ?? [];
  const checks = planChecks(preview?.preview ?? null, plan?.traceabilityPassed ?? null);
  const invalidChecks = checks.state === "problems" ? checks.invalid : [];

  const currentPreset = preview?.preset ?? "Balanced";
  const taskCount = preview?.available ? preview.taskCount : tasks.length;
  // Without a compiled plan the counts are unknown, not zero.
  const compiled = preview?.available === true || tasks.length > 0;
  const peakWorkers = preview?.peakWorkers ?? null;
  const wallClock = preview?.wallClockLabel ?? "—";
  // "~45 min with 3 parallel workers vs …" is a sentence: the figure goes on top, the rest below it in small type.
  const [timeFigure, ...timeRest] = wallClock.split(" with ");
  const timeNote = timeRest.length > 0 ? `with ${timeRest.join(" with ")}` : "Start to finish";
  const paperworkCap = preview?.paperworkCapPercent !== null && preview?.paperworkCapPercent !== undefined
    ? `${String(preview.paperworkCapPercent)}%`
    : "—";
  const crewCounts = preview?.estimatedCrewCounts ?? {};
  const approved =
    (preview?.available === true && preview.approved === true && !preview.waitingForExplicitStart) ||
    view.projectInfo?.phase === "building" ||
    view.buildActivity?.running === true;
  const needsSandboxOptIn =
    !approved &&
    view.sandboxStatus?.tier === "none" &&
    !view.sandboxStatus.unsandboxedOptIn;
  const planRejected = plan?.status === "rejected";
  const planRunning = view.work?.planning ?? plan?.status === "running";
  const traceabilityPassed = plan?.traceabilityPassed ?? null;
  const projectTitle = view.projectInfo?.title ?? view.project.name ?? "Project";

  // The price range comes with `plan.get`, not with the snapshot.
  const forecast = view.replies?.["plan.forecast"];
  const range = forecast && forecast.projectId === (view.projectInfo?.projectId ?? "") ? forecast.body : null;
  const low = range?.estimatedBuildCostLowUsd;
  const high = range?.estimatedBuildCostHighUsd;
  const costRange = typeof low === "number" && typeof high === "number" ? `$${low.toFixed(2)} to $${high.toFixed(2)}` : null;
  const needsForecast = preview?.available === true && range === null;
  useEffect(() => {
    if (needsForecast) onCommand("plan:forecast");
  }, [needsForecast, onCommand]);

  // A figure that is not known gets no tile.
  const kpis = [
    { value: compiled ? String(taskCount) : null, label: "Tasks", sub: "Pieces of work" },
    { value: peakWorkers === null ? null : String(peakWorkers), label: "Workers at once", sub: "At most" },
    { value: preview?.plannedCostLabel ?? null, label: "Planned cost", sub: "Model forecast" },
    { value: costRange, label: "Build cost", sub: "Estimate" },
    { value: preview?.wallClockLabel ? (timeFigure ?? null) : null, label: "Estimated time", sub: timeNote },
    { value: paperworkCap === "—" ? null : paperworkCap, label: "Planning share of the cost", sub: "At most" },
    { value: compiled ? String(features.length) : null, label: "Features", sub: "In this plan" },
  ].filter((kpi): kpi is { value: string; label: string; sub: string } => kpi.value !== null);

  const shown = preview?.available ? preview : undefined;
  const budget = view.budget && view.budget.projectId === view.projectInfo?.projectId ? view.budget : null;
  const budgetProject = view.projectInfo?.projectId ?? "";
  const offline = view.link?.offline === true;
  useEffect(() => {
    if (budgetProject && !offline) onCommand("budget:refresh");
  }, [budgetProject, offline, onCommand]);
  // With a plan on screen the cost line above already says what is spent and what the limit is.
  const limitField = (facts: boolean) =>
    budget ? (
      <BudgetField view={view} onCommand={onCommand} label="Spending limit" method="budget.setCap" current={budget.capMicroUsd || null} spent={budget.spentMicroUsd} facts={facts} />
    ) : null;
  const costLine = [
    `Spent so far ${budget ? money(budget.spentMicroUsd) : "not known yet"}`,
    `The build about ${costRange ?? preview?.plannedCostLabel?.replace(/^~/, "") ?? "not known yet"}`,
    `Your limit ${budget && budget.capMicroUsd !== null && budget.capMicroUsd > 0 ? money(budget.capMicroUsd) : "none set"}`,
  ].join("  ·  ");

  const noPlan = !planRejected && !planRunning && view.projectInfo?.phase !== "complete" && !preview?.available;

  return (
    <div className="ef-dash-panel" data-panel="spec-plan">
      <div className="ef-sub-bar">
        {invalidChecks.length > 0 || planRejected || subView === "diagnostics" ? (
          <button type="button" className="ef-btn" onClick={() => setSubView(subView === "diagnostics" ? "overview" : "diagnostics")}>
            {subView === "diagnostics" ? "Back to the plan" : `Show the problems (${String(Math.max(invalidChecks.length, 1))})`}
          </button>
        ) : null}
        <StopPlanningButton view={view} onCommand={onCommand} />
        {planRejected ? (
          <ActionButton view={view} command="plan-retry" onCommand={onCommand} className="ef-btn amber">
            ↻ Retry Planning
          </ActionButton>
        ) : null}
      </div>

      {subView === "overview" ? (
        <>
          {planRejected ? (
            <ErrorCard view={view} title="Planning stopped" message={plan?.error ?? "Planning failed."} onCommand={onCommand} onSelectTab={onSelectTab} />
          ) : null}
          {/* Live Status Banner */}
          <div
            className={`ef-card ${
              planRejected ? "glow-rose" : invalidChecks.length > 0 ? "glow-amber" : preview?.available ? "glow-emerald" : "glow-indigo"
            }`}
            style={{ marginBottom: 14, padding: "11px 15px", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}
          >
            {noPlan ? <Creature mood="asleep" /> : null}
            <div style={{ fontSize: 14, flex: 1 }}>
              {planRejected ? (
                <strong style={{ color: "var(--efd-rose)" }}><Sign name="failed" /> Planning stopped at {plan.stage}.</strong>
              ) : planRunning ? (
                <>
                  <strong style={{ color: "var(--efd-cyan)" }}>Planning running ({plan?.stage ?? "starting"}):</strong>{" "}
                  Generating architecture, feature plans, and verification checks for "{projectTitle}"…
                </>
              ) : view.projectInfo?.phase === "complete" ? (
                <strong style={{ color: "var(--efd-emerald)" }}><Sign name="done" /> Built. Open Result to try the app.</strong>
              ) : preview?.available && view.discovery?.planOnly ? (
                <>
                  <strong style={{ color: "var(--efd-emerald)" }}>{PLAN_ONLY_TEXT}.</strong>{" "}
                  {`${String(taskCount)} tasks planned for "${projectTitle}".`}
                </>
              ) : preview?.available ? (
                <>
                  <strong style={{ color: "var(--efd-emerald)" }}>Your plan is ready.</strong>{" "}
                  {approved ? "You started the build." : "Nothing is built until you press Start build."}
                </>
              ) : (
                <>
                  <strong>No plan yet.</strong> Answer the questions in the chat and the plan for "{projectTitle}" appears here.
                </>
              )}
            </div>
          </div>

          {shown?.product ? (
            <Product product={shown.product} />
          ) : features.length > 0 ? (
            <section className="ef-card ef-notes" aria-label="What version 1 does">
              <h3 className="ef-section-title">What version 1 does</h3>
              <ul>{features.map((feature) => <li key={feature.id}>{feature.title}</li>)}</ul>
            </section>
          ) : null}

          {shown ? (
            <div className="ef-card ef-plan-cost" data-plan-cost="true">
              <p>{costLine}</p>
              {limitField(false)}
            </div>
          ) : null}

          {shown ? <ReviewNotes notes={shown.reviewNotes ?? []} /> : null}

          <PlanWarnings view={view} onCommand={onCommand} />

          <div className="ef-card ef-start-card">
            {shown ? null : limitField(true)}
            {checks.state === "problems" ? (
              <p data-plan-checks="problems" style={{ color: "var(--efd-amber)", fontSize: 14 }}>
                The build is blocked: a check of the plan found problems.
              </p>
            ) : null}
            {needsSandboxOptIn ? (
              <div className="ef-card glow-amber" style={{ padding: "10px 12px", marginBottom: 12 }}>
                <div style={{ fontSize: 13, color: "var(--efd-amber)", marginBottom: 8 }}>
                  This computer has no safe separate space for the build. To start, allow the build to run directly on this computer. The programs it runs can then use your internet connection.
                </div>
                <ActionButton view={view} command="sandbox-opt-in" onCommand={onCommand} className="ef-btn amber">
                  Allow it on this computer
                </ActionButton>
              </div>
            ) : null}
            <StartBuildButtons
              view={view}
              onCommand={onCommand}
              disabled={approved || needsSandboxOptIn || !preview?.available}
              label={approved ? "✓ Plan approved" : "▶ Start build"}
              style={{ padding: "10px 22px", fontSize: 14 }}
            />
            {!approved && !preview?.available ? <p className="ef-muted-line">You can start the build once the plan is ready.</p> : null}
          </div>

          <details className="ef-plan-details" data-plan-details="true">
            <summary>Details</summary>
          <div className="ef-grid-2">
            <div className="ef-card">
              <div className="ef-plan-kpis">
                {kpis.map((kpi) => (
                  <div key={kpi.label} className={`ef-kpi-card${kpi.value.length > 18 ? " wide" : ""}`} {...(kpi.label === "Build cost" ? { "data-build-cost": "true" } : {})}>
                    <div className={`ef-kpi-val${kpi.value.length > 8 ? " long" : ""}`}>{kpi.value}</div>
                    <div className="ef-kpi-label">{kpi.label}</div>
                    <div className="ef-kpi-sub">{kpi.sub}</div>
                  </div>
                ))}
              </div>
              {kpis.length === 0 ? <p className="ef-muted-line">Task count, cost and time appear here once the plan is ready.</p> : null}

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
                  { id: "Fastest", sub: "Most workers at once" },
                  { id: "Balanced", sub: "Recommended" },
                  { id: "Cheapest", sub: "Lowest spend" },
                ].map((preset) => {
                  const active = currentPreset.toLowerCase() === preset.id.toLowerCase();
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      className={`ef-card ef-preset ${active ? "glow-indigo" : ""}`}
                      aria-pressed={active}
                      disabled={view.link?.offline === true}
                      onClick={() => onCommand(`plan-preset:${preset.id}`)}
                    >
                      <div style={{ fontSize: 14, fontWeight: 600, color: "var(--efd-text)" }}>{preset.id}</div>
                      <div style={{ fontSize: 13, color: "var(--efd-text-muted)", marginTop: 2 }}>{preset.sub}</div>
                    </button>
                  );
                })}
              </div>

              <div
                className={`ef-card ${checks.state === "problems" ? "glow-amber" : checks.state === "passed" ? "glow-emerald" : ""}`}
                data-plan-checks={checks.state}
                style={{ padding: "11px 13px", marginBottom: 14 }}
              >
                <div style={{ fontWeight: 600, fontSize: 14, color: checks.state === "problems" ? "var(--efd-amber)" : checks.state === "passed" ? "var(--efd-emerald)" : "var(--efd-text)" }}>
                  Plan checks: {checks.label}
                </div>
                <div style={{ fontSize: 13, color: "var(--efd-text-muted)", marginTop: 3 }}>
                  {checks.state === "passed"
                    ? "Every requirement has a task and a check."
                    : checks.state === "problems"
                      ? "The build is blocked until these are fixed. Open the check details."
                      : "Checks run once every feature has been planned."}
                </div>
              </div>

              <div className="ef-card ef-isolation">
                <span>
                  Build isolation: <strong title={`Sandbox tier: ${view.sandboxStatus?.tier ?? "unknown"}`}>{view.sandboxStatus?.tier ?? "not checked yet"}</strong>
                  {view.sandboxStatus?.unsandboxedOptIn ? " (running on this computer without isolation is allowed)" : ""}
                </span>
                {view.sandboxStatus?.tier === "none" && !view.sandboxStatus.unsandboxedOptIn ? (
                  <ActionButton view={view} command="sandbox-opt-in" onCommand={onCommand} style={{ padding: "3px 9px", fontSize: 13 }}>
                    Enable
                  </ActionButton>
                ) : null}
              </div>
            </div>

            {/* Right Card: Feature Breakdown, First Tasks & Exported Files */}
            <div className="ef-card">
              <div className="ef-section-kicker">FEATURES AND REQUIREMENTS</div>
              <h3 className="ef-section-title">Planned Features{compiled ? ` (${String(features.length)})` : ""}</h3>

              <div style={{ display: "flex", flexDirection: "column", gap: 7, marginBottom: 16 }}>
                {features.length === 0 ? (
                  <p style={{ fontSize: 14, color: "var(--efd-text-muted)", margin: 0 }}>No features yet.</p>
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
                        background: "var(--efd-bg-inset)",
                        border: "1px solid var(--efd-border)",
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 14, fontWeight: 600, color: "var(--efd-text)" }}>{feat.title}</div>
                        <div style={{ fontSize: 13, color: "var(--efd-text-muted)", marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {feat.summary}
                        </div>
                      </div>
                      <span className="ef-pill-badge">{feat.taskCount} tasks</span>
                    </div>
                  ))
                )}
              </div>

              {tasks.length === 0 ? (
                <div data-no-plan="true" style={{ marginBottom: 12 }}>
                  <p style={{ fontSize: 14, color: "var(--efd-text-muted)", margin: "0 0 8px" }}>
                    {architectureParts > 0
                      ? `No plan yet. The architecture has ${String(architectureParts)} part${architectureParts === 1 ? "" : "s"}.`
                      : "No plan yet."}
                  </p>
                  {architectureParts > 0 ? (
                    <button type="button" className="ef-btn" onClick={onOpenCanvas}>
                      Open Canvas
                    </button>
                  ) : null}
                </div>
              ) : null}
              <div className="ef-section-kicker">First tasks{compiled ? ` (${String(tasks.length)} total)` : ""}</div>
              <div className={tasks.length === 0 ? "ef-muted-line" : "ef-code-box"} style={{ marginTop: 6, maxHeight: 190, overflowY: "auto" }}>
                {tasks.length === 0
                  ? "No tasks yet."
                  : tasks.slice(0, 12).map((t, idx) => {
                      const scope = t.writeScope.length > 0 ? t.writeScope.join(", ") : "scoped files";
                      return (
                        <div key={t.taskId} style={{ padding: "2px 0" }}>
                          <span style={{ color: "var(--efd-cyan)" }}>{String(idx + 1).padStart(2, "0")}</span>{" "}
                          <span style={{ color: "var(--efd-indigo)" }}>[{t.level}]</span>{" "}
                          <strong>{t.title}</strong>{" "}
                          <span style={{ color: "var(--efd-text-dim)" }}>→ {scope}</span>
                        </div>
                      );
                    })}
              </div>

              {exportedFiles.length > 0 ? (
                <div style={{ marginTop: 12 }}>
                  <div className="ef-section-kicker">Exported Plan Artifacts ({exportedFiles.length})</div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 5, marginTop: 4 }}>
                    {exportedFiles.slice(0, 8).map((file) => (
                      <span key={file} className="ef-pill-badge ef-pill-path" style={{ fontFamily: "var(--efd-mono)", fontSize: 13 }}>
                        {file}
                      </span>
                    ))}
                  </div>
                </div>
              ) : null}
            </div>
          </div>
          <OwnerNotes view={view} onCommand={onCommand} />
          <PlanControls view={view} onCommand={onCommand} />
          <button type="button" className="ef-btn" onClick={() => setSubView("diagnostics")}>
            Planning checks
          </button>
          </details>
        </>
      ) : (
        <div className="ef-grid-2">
          <div className="ef-card">
            <div className="ef-section-kicker">TRACEABILITY AUDIT</div>
            <h3 className="ef-section-title">Requirements &amp; Check Diagnostics</h3>
            {planRejected ? (
              <div className="ef-card glow-rose" style={{ marginBottom: 12, padding: 12 }}>
                <div style={{ fontWeight: 600, color: "var(--efd-rose)", fontSize: 14 }}>Planning Failure ({plan.stage})</div>
                <div style={{ fontSize: 13, color: "var(--efd-rose)", marginTop: 4 }}>{plan.error ?? "Unknown planning failure"}</div>
              </div>
            ) : null}
            {checks.state === "problems" ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 12 }}>
                {traceabilityPassed === false ? (
                  <div className="ef-card glow-amber" style={{ padding: 10, fontSize: 13, color: "var(--efd-text)" }}>
                    A requirement has no task or no check.
                  </div>
                ) : null}
                {invalidChecks.map((gap) => (
                  <div key={gap.checkId} className="ef-card glow-amber" style={{ padding: 10 }}>
                    <strong style={{ fontSize: 14, color: "var(--efd-amber)" }}>{gap.checkId}</strong>
                    <div style={{ fontSize: 13, color: "var(--efd-text)", marginTop: 3 }}>{gap.reason}</div>
                  </div>
                ))}
              </div>
            ) : (
              <div className={`ef-card ${checks.state === "passed" ? "glow-emerald" : ""}`} style={{ padding: 12, fontSize: 14, color: checks.state === "passed" ? "var(--efd-emerald)" : "var(--efd-text)", marginBottom: 12 }}>
                Plan checks: {checks.label}
              </div>
            )}
            <div style={{ display: "flex", gap: 8 }}>
              <ActionButton view={view} command="plan-retry" onCommand={onCommand} className="ef-btn amber">
                ↻ Retry Planning
              </ActionButton>
              <button type="button" className="ef-btn" onClick={() => setSubView("overview")}>
                Back to Plan Preview
              </button>
            </div>
          </div>

          <div className="ef-card">
            <div className="ef-section-kicker">UNSETTLED QUESTIONS ({openQuestions.length})</div>
            <h3 className="ef-section-title">Open Decisions</h3>
            {openQuestions.length === 0 ? (
              <div className="ef-card glow-emerald" style={{ padding: 12, fontSize: 14, color: "var(--efd-emerald)" }}>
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
                      background: "var(--efd-bg-inset)",
                      border: "1px solid rgba(251,191,36,0.28)",
                      fontSize: 14,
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
      {/* Always here: a lost or failed plan is when an earlier version is wanted. */}
      <EarlierVersions view={view} onCommand={onCommand} />
    </div>
  );
});
