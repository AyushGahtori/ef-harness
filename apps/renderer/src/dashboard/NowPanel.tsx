import { useEffect, useRef, useState } from "react";
import type { ActivityStore } from "../shell/activity-store.js";
import { control } from "../shell/controls.js";
import type { DashboardCommand } from "../shell/commands.js";
import type { CenterTabId, DaemonView } from "../shell/types.js";
import { ActionButton } from "./ActionButton.js";
import { ActivityFeed } from "./ActivityFeed.js";
import { BuildWaitingCard } from "./BuildWaitingCard.js";
import { QuickFixCard } from "./QuickFixCard.js";
import { UndoCard } from "./UndoCard.js";
import { formatMicroUsd } from "./board-cards.js";
import { ConfirmButton } from "./ConfirmButton.js";
import { ErrorCard } from "./ErrorCard.js";
import { PlanNotes } from "./PlanNotes.js";
import { StopPlanningButton } from "./RecoveryControls.js";
import { Creature } from "../ocean/Ocean.js";
import { nowModel, QUIET_NOTICE_MS, quietNotice, timeLeft, type StageStep } from "./now.js";
import {
  ArrowRightIcon,
  BoardIcon,
  CanvasIcon,
  CheckMarkIcon,
  OctopusBadge,
  OfficeIcon,
  PlanIcon,
  ResultIcon,
} from "./Icons.js";

interface NowPanelProps {
  readonly view: DaemonView;
  readonly activity: ActivityStore;
  readonly onCommand: (command: DashboardCommand) => void;
  readonly onSelectTab: (tab: CenterTabId) => void;
  readonly onOpenTask: (taskId: string) => void;
}

const STAGE_TAB: Readonly<Record<string, CenterTabId>> = {
  questions: "spec-plan",
  spec: "spec-plan",
  research: "spec-plan",
  architecture: "canvas",
  plan: "spec-plan",
  build: "swarm",
  check: "board",
  ready: "ship",
};

function QuestionAnswer({ view, id, question, onCommand }: { readonly view: DaemonView; readonly id: string; readonly question: string; readonly onCommand: (command: DashboardCommand) => void }) {
  const [answer, setAnswer] = useState("");
  const text = answer.trim();
  return (
    <div className="ef-setting">
      <label>
        <span className="ef-sr-only">Your answer to: {question}</span>
        <input className="ef-input" value={answer} placeholder="Type your answer" onChange={(event) => setAnswer(event.target.value)} />
      </label>
      <ActionButton view={view} command={control("inbox.resolve", { id, resolution: "answered", answer: text })} onCommand={onCommand} className="ef-btn primary" disabled={text.length === 0}>
        Send answer
      </ActionButton>
    </div>
  );
}

function StageGlyph({ state }: { readonly state: StageStep["state"] }) {
  if (state === "done") return <CheckMarkIcon size={12} />;
  if (state === "current") return <span className="ef-stage-pulse" aria-hidden="true" />;
  if (state === "failed") return <span aria-hidden="true">×</span>;
  return <span className="ef-stage-hollow" aria-hidden="true" />;
}

export function NowPanel({ view, activity, onCommand, onSelectTab, onOpenTask }: NowPanelProps) {
  const projectId = view.projectInfo?.projectId ?? "";
  const [now, setNow] = useState(() => Date.now());
  const model = nowModel(view, now);

  // Spend is read again whenever the run moves to another stage.
  useEffect(() => {
    if (projectId) onCommand("budget:refresh");
  }, [projectId, model.stage, model.running, model.workers.length, onCommand]);

  useEffect(() => {
    if (!model.running) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [model.running]);

  // When this run was first seen, for this project.
  const runningSince = useRef<{ readonly projectId: string; readonly at: number } | null>(null);
  // Without the backend nothing is known about the run, so it is never reported as still working.
  const working = model.running && view.link?.offline !== true;
  if (!working) runningSince.current = null;
  else if (runningSince.current?.projectId !== projectId) runningSince.current = { projectId, at: Date.now() };
  const quiet = quietNotice(working, activity.lastEventAt, now, runningSince.current?.at);
  // A lost update would leave "working" on screen for good, so a quiet spell reads the state again, once every 30 s.
  const isQuiet = quiet !== null;
  useEffect(() => {
    if (!isQuiet) return undefined;
    onCommand("state:refresh");
    const timer = setInterval(() => onCommand("state:refresh"), QUIET_NOTICE_MS);
    return () => clearInterval(timer);
  }, [isQuiet, onCommand]);
  const estimate = model.building ? timeLeft(activity.snapshot(), model.cards, now) : null;
  const budget = view.budget?.projectId === projectId ? view.budget : null;
  const spend = budget
    ? `${formatMicroUsd(budget.spentMicroUsd)}${budget.capMicroUsd !== null ? ` of ${formatMicroUsd(budget.capMicroUsd)}` : ""}${
        budget.dailyCapMicroUsd && budget.dailySpentMicroUsd !== null ? ` · today, all projects: ${formatMicroUsd(budget.dailySpentMicroUsd)} of ${formatMicroUsd(budget.dailyCapMicroUsd)}` : ""
      }`
    : null;
  const budgetRatio =
    budget && budget.capMicroUsd !== null && budget.capMicroUsd > 0
      ? Math.min(1, Math.max(0, budget.spentMicroUsd / budget.capMicroUsd))
      : null;
  const problem = view.plan?.status === "rejected" && !model.running ? (view.plan.error ?? "Planning failed.") : null;

  const archPayload = view.architecture as { revision?: { nodes?: unknown }; nodes?: unknown } | null | undefined;
  const rawArchNodes = archPayload?.revision?.nodes ?? archPayload?.nodes;
  const archNodes = Array.isArray(rawArchNodes) ? rawArchNodes.length : 0;
  const planTasks = view.plan?.tasks.length ?? 0;
  const doneCards = model.cards.filter((card) => card.lane === "Done").length;
  const totalCards = model.cards.length;
  const activeWorkers = model.workers.length;

  const stopBuild = (
    <ConfirmButton view={view} command="stop-build" onCommand={onCommand} question="Stop the build? Tasks that are running end now and their unfinished work is not merged." confirmLabel="Stop build">
      Stop
    </ConfirmButton>
  );

  const heroTone =
    working
      ? "is-working"
      : model.status.key === "needs-you" || model.status.key === "paused"
        ? "is-attention"
        : model.status.key === "failed"
          ? "is-error"
          : "";

  // The hero's worker: only a state the words already say.
  const mascot = !projectId
    ? ({ mood: "asleep" } as const)
    : model.status.key === "complete"
      ? ({ mood: "happy", sign: "done" } as const)
      : model.status.key === "failed"
        ? ({ mood: "sad", sign: "failed" } as const)
        : model.status.key === "needs-you" || model.permissions.length + model.questions.length > 0
          ? ({ mood: "waving", sign: "waiting" } as const)
          : null;

  return (
    <div className="ef-now">
      {/* Hero Status Banner */}
      <section className={`ef-card ef-now-head ${heroTone}`}>
        <div className="ef-now-hero-top">
          {mascot ? (
            <Creature {...mascot} hue={0} />
          ) : (
            <div className={`ef-now-mascot ${working ? "is-working" : ""}`} aria-hidden="true">
              <OctopusBadge size={34} variant="head" color={working ? "#22d3ee" : "#2bb3a3"} seed={projectId || "ef-inko"} />
            </div>
          )}
          <div className="ef-now-hero-copy">
            <div className="ef-now-kicker">
              <span className="ef-now-kicker-project">{model.title}</span>
              {model.stage ? <span className="ef-now-kicker-pill">{model.stage}</span> : null}
              {model.attempt ? <span className="ef-now-kicker-pill">{model.attempt}</span> : null}
            </div>
            <h2 className="ef-now-headline" aria-live="polite">
              {model.headline}
              {model.step ? <span className="ef-now-step-tag">{model.step}</span> : null}
            </h2>
          </div>
        </div>

        {spend || model.model || estimate ? (
          <div className="ef-now-meta-band">
            {budgetRatio !== null ? (
              <div className="ef-now-budget-bar" aria-hidden="true">
                <div
                  className={`ef-now-budget-fill ${budgetRatio >= 0.85 ? "warn" : ""}`}
                  style={{ width: `${String(Math.round(budgetRatio * 100))}%` }}
                />
              </div>
            ) : null}
            <p className="ef-now-meta-text">{[model.model, spend, estimate].filter(Boolean).join(" · ")}</p>
          </div>
        ) : null}

        <div className="ef-row ef-now-actions">
          {model.building && model.status.key !== "paused" ? (
            <ActionButton view={view} command="pause-build" onCommand={onCommand}>
              Pause
            </ActionButton>
          ) : null}
          {model.status.key === "paused" || model.status.key === "stopped" ? (
            <ActionButton view={view} command="resume-build" onCommand={onCommand} className="ef-btn primary">
              Resume
            </ActionButton>
          ) : null}
          {model.building ? stopBuild : null}
          <StopPlanningButton view={view} onCommand={onCommand} />
          {model.status.key === "plan-ready" ? (
            <button type="button" className="ef-btn primary" onClick={() => onSelectTab("spec-plan")}>
              Review the plan
            </button>
          ) : null}
          {working ? (
            <button type="button" className="ef-btn ef-btn-reef" onClick={() => onSelectTab("swarm")}>
              <OctopusBadge size={15} variant="octopus" color="#5eead4" seed="hero-reef" />
              <span>Watch octopuses work</span>
            </button>
          ) : null}
        </div>

        {quiet ? (
          <p className="ef-now-quiet" role="status">
            {quiet.text}
            {quiet.offerStop ? (
              <button type="button" className="ef-link" onClick={() => onSelectTab("diagnostics")}>
                View details
              </button>
            ) : null}
          </p>
        ) : null}
      </section>

      {/* Connected Stage Stepper */}
      <ol className="ef-card ef-stages" aria-label="Project stages">
        {model.stages.map((stage) => {
          const targetTab = STAGE_TAB[stage.id];
          return (
            <li key={stage.id} className={stage.state} {...(stage.state === "current" ? { "aria-current": "step" as const } : {})}>
              <button
                type="button"
                className="ef-stage-btn"
                onClick={() => {
                  if (targetTab) onSelectTab(targetTab);
                }}
              >
                <span className="ef-stage-node">
                  <StageGlyph state={stage.state} />
                </span>
                <span className="ef-stage-label">{stage.label}</span>
                <span className="ef-sr-only"> {stage.state === "waiting" ? "not started" : stage.state}</span>
              </button>
            </li>
          );
        })}
      </ol>

      {/* Quick-Jump Workspace Destinations */}
      <section className="ef-quick-grid" aria-label="Workspace shortcuts">
        <button type="button" className="ef-quick-tile featured" onClick={() => onSelectTab("swarm")}>
          <span className="ef-quick-ico reef">
            <OctopusBadge size={22} variant="octopus" color="#2bb3a3" seed="quick-reef" />
          </span>
          <span className="ef-quick-copy">
            <span className="ef-quick-title">Octopus Reef</span>
            <span className="ef-quick-sub">
              {activeWorkers > 0
                ? `${String(activeWorkers)} ${activeWorkers === 1 ? "octopus" : "octopuses"} working live`
                : "Watch your AI crew work live"}
            </span>
          </span>
          <span className="ef-quick-arrow"><ArrowRightIcon size={14} /></span>
        </button>

        <button type="button" className="ef-quick-tile" onClick={() => onSelectTab("office")}>
          <span className="ef-quick-ico indigo">
            <OfficeIcon size={18} />
          </span>
          <span className="ef-quick-copy">
            <span className="ef-quick-title">Office Floor</span>
            <span className="ef-quick-sub">Rooms, agents &amp; step replay</span>
          </span>
          <span className="ef-quick-arrow"><ArrowRightIcon size={14} /></span>
        </button>

        <button type="button" className="ef-quick-tile" onClick={() => onSelectTab("canvas")}>
          <span className="ef-quick-ico violet">
            <CanvasIcon size={18} />
          </span>
          <span className="ef-quick-copy">
            <span className="ef-quick-title">Architecture Canvas</span>
            <span className="ef-quick-sub">
              {archNodes > 0 ? `${String(archNodes)} system parts mapped` : "Interactive architecture map"}
            </span>
          </span>
          <span className="ef-quick-arrow"><ArrowRightIcon size={14} /></span>
        </button>

        <button type="button" className="ef-quick-tile" onClick={() => onSelectTab("spec-plan")}>
          <span className="ef-quick-ico blue">
            <PlanIcon size={18} />
          </span>
          <span className="ef-quick-copy">
            <span className="ef-quick-title">Spec &amp; Plan</span>
            <span className="ef-quick-sub">
              {planTasks > 0 ? `${String(planTasks)} planned tasks` : "Scope, decisions & tasks"}
            </span>
          </span>
          <span className="ef-quick-arrow"><ArrowRightIcon size={14} /></span>
        </button>

        <button type="button" className="ef-quick-tile" onClick={() => onSelectTab("board")}>
          <span className="ef-quick-ico cyan">
            <BoardIcon size={18} />
          </span>
          <span className="ef-quick-copy">
            <span className="ef-quick-title">Task Board</span>
            <span className="ef-quick-sub">
              {totalCards > 0 ? `${String(doneCards)} of ${String(totalCards)} tasks finished` : "Kanban lanes & checks"}
            </span>
          </span>
          <span className="ef-quick-arrow"><ArrowRightIcon size={14} /></span>
        </button>

        <button type="button" className="ef-quick-tile" onClick={() => onSelectTab("ship")}>
          <span className="ef-quick-ico amber">
            <ResultIcon size={18} />
          </span>
          <span className="ef-quick-copy">
            <span className="ef-quick-title">Your App</span>
            <span className="ef-quick-sub">Open, preview &amp; save to folder</span>
          </span>
          <span className="ef-quick-arrow"><ArrowRightIcon size={14} /></span>
        </button>
      </section>

      {problem ? <ErrorCard view={view} title="Planning stopped" message={problem} onCommand={onCommand} onSelectTab={onSelectTab} /> : null}

      <PlanNotes view={view} onCommand={onCommand} />

      <BuildWaitingCard view={view} onCommand={onCommand} now={now} />

      {view.installProgress?.active ? (
        <section className="ef-card" data-install-progress="active" role="status">
          <div className="ef-card-head-row">
            <h3>Installing dependencies</h3>
            <span className="ef-pill-badge indigo">{view.installProgress.manager}</span>
          </div>
          <p className="ef-muted-line" style={{ marginTop: 6 }}>
            Resolving and linking packages safely into the project store (install scripts disabled).
          </p>
        </section>
      ) : null}

      {(view.assumptions?.length ?? 0) > 0 ? (
        <section className="ef-card" data-assumptions-card="true">
          <details>
            <summary style={{ cursor: "pointer", fontWeight: 600, fontSize: 14 }}>
              Worker assumptions ({view.assumptions?.length ?? 0})
            </summary>
            <ul style={{ listStyle: "none", padding: 0, margin: "10px 0 0", display: "grid", gap: 8 }}>
              {(view.assumptions ?? []).slice(0, 12).map((item) => (
                <li key={item.id} className="ef-kpi-card" style={{ padding: "8px 10px" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "center" }}>
                    <strong style={{ fontSize: 14 }}>{item.topic}</strong>
                    <span className={`ef-pill-badge ${item.impact === "high" ? "amber" : item.impact === "medium" ? "indigo" : "emerald"}`}>
                      {item.impact} · {item.status}
                    </span>
                  </div>
                  <div style={{ fontSize: 13, color: "var(--efd-text-muted)", marginTop: 4 }}>{item.assumption}</div>
                </li>
              ))}
            </ul>
          </details>
        </section>
      ) : null}

      <QuickFixCard view={view} onCommand={onCommand} />

      {model.permissions.length + model.questions.length > 0 ? (
        <section className="ef-card ef-needs">
          <div className="ef-with-creature">
            <Creature mood="waving" hue={5} sign="waiting" />
            <h3>Needs you ({model.permissions.length + model.questions.length})</h3>
          </div>
          {model.permissions.map((card) => (
            <div key={card.requestId} className="ef-need">
              <p>
                The build wants to run {card.tool}
                <code className="ef-need-command">{card.detail ?? "(the command was not shown)"}</code>
              </p>
              <div className="ef-row">
                <ActionButton view={view} command={`permission:allow:${card.attemptId}:${card.requestId}`} onCommand={onCommand} className="ef-btn primary">
                  Allow once
                </ActionButton>
                <ActionButton view={view} command={`permission:deny:${card.attemptId}:${card.requestId}`} onCommand={onCommand}>
                  Deny
                </ActionButton>
              </div>
            </div>
          ))}
          {model.questions.map((question) => (
            <div key={question.id} className="ef-need">
              <p>{question.question}</p>
              <QuestionAnswer view={view} id={question.id} question={question.question} onCommand={onCommand} />
            </div>
          ))}
        </section>
      ) : null}

      {model.workers.length > 0 ? (
        <section className="ef-card ef-workers-card">
          <div className="ef-card-head-row">
            <h3>Working now</h3>
            <button type="button" className="ef-btn ef-btn-reef" onClick={() => onSelectTab("swarm")}>
              <OctopusBadge size={14} variant="octopus" color="#5eead4" seed="workers-reef" />
              <span>Open Reef</span>
            </button>
          </div>
          <ul className="ef-workers">
            {model.workers.map((worker) => (
              <li key={worker.taskId}>
                <button type="button" className="ef-task-link" onClick={() => onOpenTask(worker.taskId)}>{worker.text}</button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <ActivityFeed store={activity} onOpenTask={onOpenTask} offline={view.link?.offline === true} names={new Map(model.cards.map((card) => [card.id, card.title]))} />
      <UndoCard view={view} onCommand={onCommand} />
    </div>
  );
}
