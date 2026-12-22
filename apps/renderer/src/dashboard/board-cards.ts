import { boardSnapshotFromPayload } from "../cockpit/board/apply-projection.js";
import { mapTaskToBoardLane } from "../cockpit/board/map-task-to-board-lane.js";
import type { BoardLaneId } from "../cockpit/board/types.js";
import type { DaemonView } from "../shell/types.js";

export type LaneId = "Queued" | "Working" | "Waiting on You" | "Held" | "Verifying" | "Integrating" | "Done";

const LANE_NAMES: Record<BoardLaneId, LaneId> = {
  queued: "Queued",
  working: "Working",
  waiting_on_you: "Waiting on You",
  held: "Held",
  verifying: "Verifying",
  integrating: "Integrating",
  done: "Done",
};

/** What a person reads for a column. The keys stay as they are in the data. */
export const laneLabel = (lane: LaneId): string => (lane === "Held" ? "On hold" : lane === "Integrating" ? "Merging" : lane);

export interface TaskStep {
  readonly label: "Write code" | "Tests" | "Review" | "Merge";
  readonly state: "done" | "now" | "waiting";
}

export interface BoardTaskCard {
  readonly id: string;
  readonly title: string;
  readonly feature: string;
  readonly level: string;
  readonly lane: LaneId;
  readonly writeScope: readonly string[];
  readonly state: string;
  /** Why the task is not moving: every hold, what it waits for, what it needs from you. */
  readonly reasons: readonly string[];
  /** Empty until the task has started. */
  readonly steps: readonly TaskStep[];
  readonly attempt: number | null;
  readonly elapsed: string | null;
  readonly costLabel: string | null;
  readonly model: string | null;
}

export interface BoardModel {
  readonly cards: readonly BoardTaskCard[];
  /** "used/limit" texts; null when there is no board yet. An unknown limit shows as "—". */
  readonly workers: string | null;
  readonly runSlots: string | null;
}

const STEPS = ["Write code", "Tests", "Review", "Merge"] as const;

function stepsFor(lane: LaneId, reviewing: boolean): readonly TaskStep[] {
  const current = lane === "Working" ? 0 : lane === "Verifying" ? (reviewing ? 2 : 1) : lane === "Integrating" ? 3 : lane === "Done" ? 4 : -1;
  if (current < 0) return [];
  return STEPS.map((label, index) => ({ label, state: index < current ? "done" : index === current ? "now" : "waiting" }));
}

export function formatElapsedSeconds(seconds: number): string {
  if (seconds < 60) return `${String(seconds)}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${String(minutes)}m ${String(seconds % 60)}s`;
  return `${String(Math.floor(minutes / 60))}h ${String(minutes % 60)}m`;
}

export function formatMicroUsd(micro: number): string {
  if (micro > 0 && micro < 10_000) return "< $0.01";
  return `$${(micro / 1_000_000).toFixed(2)}`;
}

export function boardModel(view: Pick<DaemonView, "board" | "plan"> & { readonly work?: DaemonView["work"] | undefined }): BoardModel {
  // A task's saved state outlives the build that set it (a crash, a restart, an error). With no build running, nobody is on it.
  const idle = view.work ? !view.work.building : false;
  const planTasks = new Map((view.plan?.tasks ?? []).map((task) => [task.taskId, task]));
  const featureTitles = new Map((view.plan?.features ?? []).map((feature) => [feature.id, feature.title]));
  const board = boardSnapshotFromPayload(view.board ?? null);

  if (!board || board.tasks.length === 0) {
    const cards = [...planTasks.values()].map(
      (task): BoardTaskCard => ({
        id: task.taskId,
        title: task.title,
        feature: featureTitles.get(task.featureId) ?? task.featureId,
        level: task.level,
        lane: "Queued",
        writeScope: task.writeScope,
        state: "Not started",
        reasons: [],
        steps: [],
        attempt: null,
        elapsed: null,
        costLabel: null,
        model: null,
      }),
    );
    return { cards, workers: null, runSlots: null };
  }

  const finished = new Set(board.tasks.filter((task) => mapTaskToBoardLane(task) === "done").map((task) => task.taskId));
  const cards = board.tasks.map((task): BoardTaskCard => {
    const saved = LANE_NAMES[mapTaskToBoardLane(task)];
    const interrupted = idle && (saved === "Working" || saved === "Verifying");
    const lane: LaneId = interrupted ? "Queued" : saved;
    const planned = planTasks.get(task.taskId);
    const reasons = task.holds.map((hold) => `On hold: ${hold.summary}`);
    // A note for information, or anything on a finished task, is not something the task waits for.
    if (task.openInboxItemId !== null && task.inboxNeed !== "fyi" && lane !== "Done") reasons.push(`Waiting for you${task.inboxNeed ? ` (${task.inboxNeed.replaceAll("_", " ")})` : ""}`);
    if (lane !== "Done") {
      for (const wait of task.blockedBy) if (!finished.has(wait.taskId)) reasons.push(`Waiting for task ${wait.title || wait.taskId}`);
    }
    if (interrupted) reasons.push("Stopped part way. It starts again when the build resumes.");
    return {
      id: task.taskId,
      title: task.title || planned?.title || task.taskId,
      feature: featureTitles.get(task.feature) ?? task.feature,
      level: task.level,
      lane,
      writeScope: planned?.writeScope ?? [],
      state: task.state,
      reasons,
      steps: stepsFor(lane, task.reviewer !== null),
      attempt: task.attempt ?? null,
      elapsed: interrupted || task.elapsedSeconds === null ? null : formatElapsedSeconds(task.elapsedSeconds),
      costLabel: task.spendMicroUsd ? formatMicroUsd(task.spendMicroUsd) : null,
      model: task.model ?? null,
    };
  });
  const limit = (value: number | null) => (value === null ? "—" : String(value));
  return {
    cards,
    // The counts come from saved task states, so with no build running they are zero whatever was saved.
    workers: `${String(idle ? 0 : board.capacity.thinkingUsed)}/${limit(board.capacity.thinkingCapacity)}`,
    runSlots: `${String(idle ? 0 : board.capacity.runSlotsUsed)}/${limit(board.capacity.runSlotsCapacity)}`,
  };
}
