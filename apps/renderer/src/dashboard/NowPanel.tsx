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
import { nowModel, QUIET_NOTICE_MS, quietNotice, timeLeft } from "./now.js";

interface NowPanelProps {
  readonly view: DaemonView;
  readonly activity: ActivityStore;
  readonly onCommand: (command: DashboardCommand) => void;
  readonly onSelectTab: (tab: CenterTabId) => void;
  readonly onOpenTask: (taskId: string) => void;
}

const STAGE_MARK = { done: "✓", current: "●", failed: "✗", waiting: "○" } as const;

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
  const problem = view.plan?.status === "rejected" && !model.running ? (view.plan.error ?? "Planning failed.") : null;

  const stopBuild = (
    <ConfirmButton view={view} command="stop-build" onCommand={onCommand} question="Stop the build? Tasks that are running end now and their unfinished work is not merged." confirmLabel="Stop build">
      Stop
    </ConfirmButton>
  );

  return (
    <div className="ef-now">
      <section className="ef-card ef-now-head">
        <p className="ef-muted">{[model.title, model.stage, model.attempt].filter(Boolean).join(" · ")}</p>
        <h2 className="ef-now-headline" aria-live="polite">
          {model.headline}
          {model.step ? <span className="ef-muted"> ({model.step})</span> : null}
        </h2>
        <p className="ef-muted">{[model.model, spend, estimate].filter(Boolean).join(" · ")}</p>
        <div className="ef-row">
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

      <ol className="ef-card ef-stages" aria-label="Project stages">
        {model.stages.map((stage) => (
          <li key={stage.id} className={stage.state} {...(stage.state === "current" ? { "aria-current": "step" as const } : {})}>
            {stage.label} <span aria-hidden="true">{STAGE_MARK[stage.state]}</span>
            <span className="ef-sr-only"> {stage.state === "waiting" ? "not started" : stage.state}</span>
          </li>
        ))}
      </ol>

      {problem ? <ErrorCard view={view} title="Planning stopped" message={problem} onCommand={onCommand} onSelectTab={onSelectTab} /> : null}

      <PlanNotes view={view} onCommand={onCommand} />

      <BuildWaitingCard view={view} onCommand={onCommand} now={now} />

      <QuickFixCard view={view} onCommand={onCommand} />

      {model.permissions.length + model.questions.length > 0 ? (
        <section className="ef-card ef-needs">
          <h3>Needs you ({model.permissions.length + model.questions.length})</h3>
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
        <section className="ef-card">
          <h3>Working now</h3>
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
