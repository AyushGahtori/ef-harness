import { useEffect, useState } from "react";
import { ActionButton } from "./ActionButton.js";
import { ConfirmButton } from "./ConfirmButton.js";
import { parseDollars } from "./BudgetField.js";
import { formatMicroUsd } from "./board-cards.js";
import { control, replyOf } from "../shell/controls.js";
import type { DashboardCommand } from "../shell/commands.js";
import type { DaemonView } from "../shell/types.js";
import { Creature, Sign } from "../ocean/Ocean.js";

interface BuildWaitingCardProps {
  readonly view: DaemonView;
  readonly onCommand: (command: DashboardCommand) => void;
  /** The page's clock, for the first draw of the countdown. */
  readonly now: number;
}

interface Task {
  readonly taskId: string;
  readonly title: string;
  readonly message?: string;
}

/** The reply of `build.waiting`. */
interface Waiting {
  readonly running?: boolean;
  readonly retryAt?: number | null;
  readonly message?: string | null;
  readonly cap?: { readonly reached: boolean; readonly spentMicroUsd: number; readonly capMicroUsd: number };
  readonly held?: readonly Task[];
  readonly failed?: readonly Task[];
  readonly leftOut?: readonly Task[];
}

const clockLeft = (ms: number): string => {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return seconds < 60 ? `${String(seconds)} s` : `${String(Math.floor(seconds / 60))} min ${String(seconds % 60)} s`;
};

/** Why a build is standing still, with the ways out: a higher cap, another try, leaving a task out, or waiting. */
export function BuildWaitingCard({ view, onCommand, now }: BuildWaitingCardProps) {
  const projectId = view.projectInfo?.projectId ?? "";
  const offline = view.link?.offline === true;
  const work = `${String(view.work?.building)}:${String(view.work?.lastBuild)}:${view.buildActivity?.taskId ?? ""}:${view.buildActivity?.type ?? ""}`;
  useEffect(() => {
    if (projectId && !offline) onCommand(control("build.waiting"));
  }, [projectId, offline, work, onCommand]);

  const state = replyOf(view, "build.waiting") as Waiting | null;
  const retryAt = state?.retryAt ?? null;
  const [tick, setTick] = useState(now);
  useEffect(() => {
    if (retryAt === null) return undefined;
    setTick(Date.now());
    const timer = setInterval(() => setTick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [retryAt]);

  const [dollars, setDollars] = useState("");
  const [leaving, setLeaving] = useState<string | null>(null);
  useEffect(() => {
    setLeaving(null);
    setDollars("");
  }, [projectId]);

  if (!state) return null;
  const cap = state.cap?.reached === true && state.running !== true ? state.cap : null;
  const stuck = [...(state.held ?? []), ...(state.failed ?? []).filter((task) => !(state.held ?? []).some((held) => held.taskId === task.taskId))];
  const leftOut = state.leftOut ?? [];
  if (!cap && retryAt === null && stuck.length === 0 && leftOut.length === 0) return null;

  const preview = replyOf(view, "build.leaveOutTask");
  const wanted = preview && preview.applied === false ? (preview.leftOut as readonly Task[]) : [];
  // The same rules as the budget box: any amount, a plain message for anything that is not one.
  const { microUsd, error } = parseDollars(dollars);
  const tooLow = cap !== null && microUsd !== null && microUsd <= cap.spentMicroUsd;
  const raise = microUsd !== null && !tooLow;

  // Only a cap or a stuck task asks for you. A wait for the model does not.
  const asks = cap !== null || stuck.length > 0;
  const gaveUp = new Set((state.failed ?? []).map((task) => task.taskId));
  return (
    <section className="ef-card ef-needs">
      <div className="ef-with-creature">
        <Creature mood={asks ? "waving" : "asleep"} hue={5} {...(asks ? { sign: "waiting" as const } : {})} />
        <div>
          <h3>The build is waiting</h3>
          {state.message ? <p>{state.message}</p> : null}
        </div>
      </div>
      {retryAt !== null ? (
        <p role="timer">{retryAt > tick ? `The model accepts requests again in ${clockLeft(retryAt - tick)}.` : state.running === true ? "The wait is over. The build is carrying on." : "The wait is over. Resume the build."}</p>
      ) : null}
      {cap ? (
        <div className="ef-need">
          <p>
            The spending cap is reached: {formatMicroUsd(cap.spentMicroUsd)} of {formatMicroUsd(cap.capMicroUsd)}.
          </p>
          <div className="ef-setting">
            <label>
              <span>New cap in dollars</span>
              <input className="ef-input" type="text" inputMode="decimal" autoComplete="off" aria-invalid={error !== null || tooLow} value={dollars} onChange={(event) => setDollars(event.target.value)} />
            </label>
            <ActionButton
              view={view}
              command={control("budget.raiseAndResume", { capMicroUsd: microUsd ?? 0 })}
              onCommand={onCommand}
              className="ef-btn primary"
              disabled={!raise}
            >
              Raise the cap and resume
            </ActionButton>
          </div>
          {error ? <p className="ef-budget-note error" role="alert">{error}</p> : null}
          {tooLow ? <p className="ef-budget-note warn" role="status">Type more than the {formatMicroUsd(cap.spentMicroUsd)} already spent.</p> : null}
        </div>
      ) : null}
      {stuck.map((task) => (
        <div key={task.taskId} className="ef-need">
          <p className="ef-signed">
            <Sign name={gaveUp.has(task.taskId) ? "failed" : "blocked"} />
            {task.title}
          </p>
          {task.message ? <p className="ef-muted-line">{task.message}</p> : null}
          <div className="ef-row">
            <ActionButton
              view={view}
              command={control("build.retryTask", { taskId: task.taskId })}
              onCommand={onCommand}
              className="ef-btn primary"
            >
              Try again
            </ActionButton>
            <ActionButton
              view={view}
              command={control("build.leaveOutTask", { taskId: task.taskId, preview: true })}
              onCommand={(command) => {
                setLeaving(task.taskId);
                onCommand(command);
              }}
            >
              Leave it out…
            </ActionButton>
            {leaving === task.taskId && wanted.some((item) => item.taskId === task.taskId) ? (
              <ConfirmButton
                view={view}
                command={control("build.leaveOutTask", { taskId: task.taskId })}
                onCommand={onCommand}
                question={`Leave out ${wanted.map((item) => `"${item.title}"`).join(", ")}? The app is built without ${wanted.length === 1 ? "it" : "them"}.`}
                confirmLabel="Leave out"
              >
                {wanted.length === 1 ? "Confirm leaving it out" : `Confirm leaving out ${String(wanted.length)} tasks`}
              </ConfirmButton>
            ) : null}
          </div>
        </div>
      ))}
      {leftOut.length > 0 ? <p className="ef-muted-line">Left out: {leftOut.map((task) => task.title).join(", ")}.</p> : null}
      {leftOut.map((task) => (
        <div key={task.taskId} className="ef-row">
          <ActionButton view={view} command={control("build.retryTask", { taskId: task.taskId })} onCommand={onCommand}>
            {`Bring back "${task.title}"`}
          </ActionButton>
        </div>
      ))}
    </section>
  );
}
