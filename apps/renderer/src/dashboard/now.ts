// What the Now page says, worked out apart from how it is drawn. A value the backend did not give is left out.
import type { ActivityItem, NeedsPermission, NeedsQuestion } from "@ef-harness/shared-contracts";
import { formatElapsed } from "@ef-harness/shared-contracts/activity-text.js";
import { chatQuestionWaiting, PLAN_ONLY_TEXT, runStatus, type RunStatus } from "../shell/run-status.js";
import type { DaemonView } from "../shell/types.js";
import { boardModel, type BoardTaskCard } from "./board-cards.js";

export interface StageStep {
  readonly id: string;
  readonly label: string;
  readonly state: "done" | "current" | "failed" | "waiting";
}

const STAGES: ReadonlyArray<{ id: string; label: string; live: string | null; phases: readonly string[] }> = [
  { id: "questions", label: "Questions", live: "discovery", phases: ["discovery", "discovering"] },
  { id: "spec", label: "Spec", live: "spec_expansion", phases: ["spec_expansion"] },
  { id: "research", label: "Research", live: "research", phases: ["research"] },
  { id: "architecture", label: "Architecture", live: "architecture", phases: ["architecture"] },
  { id: "plan", label: "Plan", live: "planning", phases: ["planning"] },
  { id: "build", label: "Build", live: "coding", phases: ["building", "coding"] },
  { id: "check", label: "Check", live: null, phases: ["verifying"] },
  { id: "ready", label: "Ready", live: null, phases: ["complete"] },
];

/** A stage is done only when the backend says so: its own stage status, or a project phase past it. */
export function stageBar(view: DaemonView): readonly StageStep[] {
  const phase = view.projectInfo?.phase ?? null;
  const fromPhase = phase === "plan_preview" ? 5 : STAGES.findIndex((stage) => phase !== null && stage.phases.includes(phase));
  // A paused or stopped phase does not say how far things got; a ready plan does, also after a restart.
  const planned = view.plan?.status === "ready" && view.plan.tasks.length > 0 && view.work?.planning !== true;
  const lastBuild = view.work?.lastBuild ?? null;
  // A build that ran means every planning stage before it was finished.
  // A finished task proves it too, after a restart when no build has run yet.
  const built = (lastBuild !== null || boardModel(view).cards.some((card) => card.lane === "Done")) && view.work?.planning !== true && view.plan?.status !== "rejected";
  const reached = fromPhase < 0 && (planned || built) ? 5 : fromPhase;
  const live = new Map((view.liveActivity?.stages ?? []).map((stage) => [stage.stage, stage.status]));
  return STAGES.map((stage, index) => {
    const stored = stage.id === "build" && lastBuild === "failed" ? "failed" : undefined;
    const status = (stage.live === null ? undefined : live.get(stage.live)) ?? stored;
    const state: StageStep["state"] =
      phase === "complete" || status === "completed" || (reached > index && status !== "failed")
        ? "done"
        : status === "failed" || (view.plan?.status === "rejected" && view.plan.stage === stage.live)
          ? "failed"
          : status === "running" || (reached === index && phase !== "plan_preview")
            ? "current"
            : "waiting";
    return { id: stage.id, label: stage.label, state };
  });
}

const STAGE_SENTENCE: Readonly<Record<string, string>> = {
  discovery: "Asking about your project.",
  discovering: "Asking about your project.",
  spec_expansion: "Writing the specification.",
  research: "Researching what the project needs.",
  architecture: "Designing the architecture.",
  planning: "Planning the tasks and their checks.",
  building: "Building your project.",
  verifying: "Checking the finished work.",
};

/** Always a sentence, never an event name. */
export function headline(view: DaemonView, status: RunStatus = runStatus(view)): string {
  if (status.key === "offline") {
    if (view.link?.lastUpdateAtMs == null) return "Not connected to the EF backend yet. Nothing is known about your project.";
    // A lost connection keeps what was last known on screen; the status pill says it is reconnecting.
    return headline({ ...view, link: { offline: false, lastUpdateAtMs: view.link.lastUpdateAtMs } });
  }
  if (view.link?.problem) return `EF could not read this project. ${view.link.problem}`;
  if (view.projectInfo?.folderMissing) {
    return `The project folder is missing: ${view.projectInfo.workspaceDir}. Move it back, or remove this project under See all.`;
  }
  if ((view.needs?.permissions.length ?? 0) > 0) return "The build is waiting for your permission.";
  if (status.key === "needs-you") return chatQuestionWaiting(view) ? "EF has a question for you in the chat." : "EF is waiting for your answer.";
  // A long text is read in parts: say which part, and how long the text is.
  const activity = view.discoveryActivity;
  if (activity?.active && activity.stage === "reading_text") {
    const label = activity.label.replace(/^thinking\s*[\u2014\u2013-]\s*/i, "");
    return activity.detail ? `${label} (${activity.detail})` : label;
  }
  if (status.key === "planning" || status.key === "building" || status.key === "checking" || status.key === "thinking") {
    // A build's status comes from the running build; the project's phase can lag a moment behind it.
    const phase = status.key === "building" ? "building" : status.key === "checking" ? "verifying" : (view.projectInfo?.phase ?? "");
    return view.currentStep?.text ?? STAGE_SENTENCE[phase] ?? `${status.label}.`;
  }
  return nextStep(view, status);
}

/** The sentence for a spending limit that is used up, or null when there is room left. */
function limitReached(view: DaemonView): string | null {
  const budget = view.budget && view.budget.projectId === view.projectInfo?.projectId ? view.budget : null;
  if (!budget) return null;
  const { dailySpentMicroUsd: today, dailyCapMicroUsd: daily, spentMicroUsd: spent, capMicroUsd: cap } = budget;
  if (daily !== null && daily > 0 && today !== null && today >= daily) return "Today's spending limit is reached. Raise it under System, Models & Budget, or resume tomorrow.";
  if (cap !== null && cap > 0 && spent >= cap) return "This project's spending limit is reached. Raise it under System, Models & Budget, then resume.";
  return null;
}

/** When nothing runs: the next useful thing to do. */
export function nextStep(view: DaemonView, status: RunStatus): string {
  if (status.key === "paused" || status.key === "stopped") {
    const limit = limitReached(view);
    if (limit) return limit;
  }
  // Nothing can plan or build without a model, so say that before suggesting either.
  if (view.projectInfo && view.models?.configured === false && ["not-started", "paused", "stopped", "failed"].includes(status.key)) {
    return "No AI connection yet. Add one under System, Connections first.";
  }
  switch (status.key) {
    case "plan-ready":
      return view.discovery?.planOnly ? `${PLAN_ONLY_TEXT}.` : "Your plan is ready. Review it, then start the build.";
    case "complete":
      return "The build is complete. Open Result to try your app and keep it.";
    case "failed":
      if (view.work?.lastChange === "failed" && view.work.lastBuild !== "failed" && view.plan?.status !== "rejected") {
        return "Your last change did not go through. The chat says why.";
      }
      return view.plan?.status === "rejected" ? "Planning stopped with a problem. See what went wrong below." : "The build stopped with a problem. See what went wrong below.";
    case "paused":
      return "The build is paused. Resume it when you are ready.";
    case "stopped":
      return "Work stopped before it finished. Resume it to continue.";
    default:
      if (view.projectInfo) return "Nothing is running. Tell EF in the chat what to build or change.";
      return "No project is open yet.";
  }
}

export const QUIET_NOTICE_MS = 30_000;
export const QUIET_OFFER_MS = 120_000;

/** While work runs and nothing has been heard for a while. Quiet from before this run began does not count. */
export function quietNotice(running: boolean, lastEventAt: number | null, now: number, since = 0): { text: string; offerStop: boolean } | null {
  if (!running || lastEventAt === null) return null;
  const quiet = now - Math.max(lastEventAt, since);
  if (quiet < QUIET_NOTICE_MS) return null;
  return { text: `Still working. No update for ${formatElapsed(quiet)}.`, offerStop: quiet >= QUIET_OFFER_MS };
}

/** An estimate from this build's own pace, only once three tasks have finished. */
export function timeLeft(items: readonly ActivityItem[], cards: readonly BoardTaskCard[], now: number): string | null {
  const finished = new Set<string>();
  let startedAt: number | null = null;
  for (const item of items) {
    if (item.kind !== "task" || !item.taskId) continue;
    if (item.status === "started" && startedAt === null) startedAt = item.at;
    if (item.status === "done") finished.add(item.taskId);
  }
  const remaining = cards.filter((card) => card.lane !== "Done").length;
  if (finished.size < 3 || startedAt === null || remaining === 0 || now <= startedAt) return null;
  return `About ${formatElapsed(((now - startedAt) / finished.size) * remaining)} left (estimate)`;
}

export interface NowWorker {
  readonly taskId: string;
  readonly text: string;
}

export interface NowModel {
  readonly title: string;
  readonly stage: string | null;
  readonly attempt: string | null;
  readonly headline: string;
  readonly step: string | null;
  readonly model: string | null;
  readonly status: RunStatus;
  readonly running: boolean;
  readonly building: boolean;
  readonly stages: readonly StageStep[];
  readonly permissions: readonly NeedsPermission[];
  readonly questions: readonly NeedsQuestion[];
  readonly workers: readonly NowWorker[];
  readonly cards: readonly BoardTaskCard[];
}

export function nowModel(view: DaemonView, nowMs: number): NowModel {
  const status = runStatus(view);
  const running = view.work ? view.work.planning || view.work.building : false;
  const stages = stageBar(view);
  const current = stages.find((stage) => stage.state === "current") ?? null;
  const liveStage = (view.liveActivity?.stages ?? []).find((stage) => stage.status === "running");
  const thinking = [...(view.liveActivity?.thinkingBlocks ?? [])].reverse();
  const model = thinking.find((block) => block.status === "thinking")?.model ?? (running ? (thinking[0]?.model ?? null) : null);
  const step = view.currentStep?.step;
  const cards = boardModel(view).cards;
  return {
    title: view.projectInfo?.title ?? (view.link?.offline ? "Project not loaded" : "No project"),
    stage: current?.label ?? null,
    attempt: liveStage?.attempt !== undefined && liveStage.attempt > 1 ? `attempt ${String(liveStage.attempt)}` : null,
    headline: headline(view, status),
    step: running && step ? `step ${String(step.index)} of ${String(step.total)}` : null,
    model: model || null,
    status,
    running,
    building: view.work?.building === true,
    stages,
    permissions: view.needs?.permissions ?? [],
    questions: view.needs?.questions ?? [],
    workers: cards
      .filter((card) => card.lane === "Working" || card.lane === "Verifying")
      .map((card, index) => ({
        taskId: card.id,
        text: [`Worker ${String(index + 1)}`, card.title, card.lane === "Verifying" ? "checking" : "writing code", card.elapsed]
          .filter(Boolean)
          .join(" · "),
      })),
    cards,
  };
}
