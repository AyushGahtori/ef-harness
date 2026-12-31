import { connectingText } from "./link-state.js";
import type { DaemonView } from "./types.js";

export type StatusTone = "grey" | "amber" | "red" | "blue" | "green";

export interface RunStatus {
  readonly key:
    | "offline"
    | "needs-you"
    | "failed"
    | "paused"
    | "planning"
    | "building"
    | "checking"
    | "thinking"
    | "stopped"
    | "plan-ready"
    | "complete"
    | "not-started";
  readonly label: string;
  readonly tone: StatusTone;
  /** Still trying: the pill shows a spinner. */
  readonly busy?: boolean;
}

/** What a project the owner asked to only plan says once the plan is finished, and what its start button says. */
export const PLAN_ONLY_TEXT = "Plan finished. No code will be written";
export const BUILD_LATER = "Build this plan";

const PLANNING_PHASES = new Set(["spec_expansion", "research", "architecture", "planning"]);
const BUILD_PHASES = new Set(["building", "verifying"]);

export function needsYouCount(view: DaemonView): number {
  return view.inbox.filter((item) => item.bucket === "needs-you" && item.unread).length;
}

/** A question the chat is showing that has no answer yet. It is not an inbox item, so the count above misses it. */
export function chatQuestionWaiting(view: DaemonView): boolean {
  const phase = view.projectInfo?.phase;
  const card = view.discovery?.currentCard;
  return (phase === "discovery" || phase === "discovering") && card?.status === "open" && card.questions.length > 0;
}

function activeWork(view: DaemonView): RunStatus | null {
  if (view.work?.planning) return { key: "planning", label: "Planning", tone: "blue" };
  if (view.work?.building) {
    return view.projectInfo?.phase === "verifying"
      ? { key: "checking", label: "Checking", tone: "blue" }
      : { key: "building", label: "Building", tone: "blue" };
  }
  if (view.discoveryActivity?.active) return { key: "thinking", label: "Thinking", tone: "blue" };
  return null;
}

/**
 * The one status every tab shows, first match wins. "Running" comes from what harnessd says is running
 * (`sections.work`), never from the name of the last event.
 */
export function runStatus(view: DaemonView): RunStatus {
  if (view.link?.offline) {
    return view.link.backend?.state === "failed"
      ? { key: "offline", label: "Not connected", tone: "red" }
      : { key: "offline", label: connectingText(view.link), tone: "grey", busy: true };
  }

  const running = activeWork(view);
  const waiting = needsYouCount(view);
  if (waiting > 0) {
    return {
      key: "needs-you",
      label: running ? `${running.label} · ${String(waiting)} waiting for you` : "Waiting for you",
      tone: "amber",
    };
  }

  if (!running && chatQuestionWaiting(view)) return { key: "needs-you", label: "Waiting for you", tone: "amber" };

  const phase = view.projectInfo?.phase ?? null;
  if (!running) {
    if (view.plan?.status === "rejected") return { key: "failed", label: "Planning failed", tone: "red" };
    if (view.work?.lastBuild === "failed") return { key: "failed", label: "Build failed", tone: "red" };
    if (view.work?.lastChange === "failed") return { key: "failed", label: "Change failed", tone: "red" };
  }

  // Before the first build and after the last one there is nothing to pause or stop, so a /pause or /stop pressed then changes no status.
  const neverBuilt = phase === "discovering" || phase === "discovery" || phase === "plan_preview";
  const idle = neverBuilt || (phase === "complete" && !running);
  const pausedRun = !idle && (view.run === "paused" || view.runtime?.paused);
  if (phase === "paused" || pausedRun || (view.steering?.pausedBySteering && !idle)) {
    return { key: "paused", label: "Paused", tone: "amber" };
  }
  if (running) return running;

  // A phase that says work is under way while nothing runs means it was interrupted.
  const interrupted = phase !== null && (PLANNING_PHASES.has(phase) || BUILD_PHASES.has(phase));
  if (phase === "stopped" || (!idle && (view.run === "stopped" || view.runtime?.stopped)) || interrupted) {
    return { key: "stopped", label: "Stopped", tone: "grey" };
  }
  if (view.planPreview?.available && view.plan?.approved !== true && phase !== "complete") {
    return view.discovery?.planOnly
      ? { key: "plan-ready", label: PLAN_ONLY_TEXT, tone: "green" }
      : { key: "plan-ready", label: "Plan ready to review", tone: "amber" };
  }
  if (phase === "complete") return { key: "complete", label: "Build complete", tone: "green" };
  return { key: "not-started", label: "Not started", tone: "grey" };
}

/** The facts `projects.summary` reports about one project. */
export interface ProjectFacts {
  readonly known: boolean;
  readonly phase: string | null;
  readonly planning: boolean;
  readonly building: boolean;
  readonly lastBuild: string | null;
  readonly paused: boolean;
  readonly needsYou: number;
  readonly folderMissing?: boolean;
}

/** The same words as `runStatus`, for a project that is not the one on screen. */
export function projectStatus(row: ProjectFacts): { readonly label: string; readonly tone: StatusTone } {
  if (row.folderMissing) return { label: "Folder missing", tone: "red" };
  if (!row.known) return { label: "—", tone: "grey" };
  const running = row.planning ? "Planning" : row.building ? (row.phase === "verifying" ? "Checking" : "Building") : null;
  if (row.needsYou > 0) {
    return { label: running ? `${running} · ${String(row.needsYou)} waiting for you` : "Waiting for you", tone: "amber" };
  }
  if (!running && row.lastBuild === "failed") return { label: "Build failed", tone: "red" };
  if (row.phase === "paused" || (row.paused && row.phase !== "plan_preview" && row.phase !== "complete")) return { label: "Paused", tone: "amber" };
  if (running) return { label: running, tone: "blue" };
  const interrupted = row.phase !== null && (PLANNING_PHASES.has(row.phase) || BUILD_PHASES.has(row.phase));
  if (row.phase === "stopped" || interrupted) return { label: "Stopped", tone: "grey" };
  if (row.phase === "plan_preview") return { label: "Plan ready to review", tone: "amber" };
  if (row.phase === "complete") return { label: "Build complete", tone: "green" };
  return { label: "Not started", tone: "grey" };
}
