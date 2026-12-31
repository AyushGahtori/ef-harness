/**
 * What every label on the stage says, derived from the store and the scene snapshot. Pure: no DOM, so the words are
 * tested in Node. Only facts the store holds are shown; no number is estimated.
 */
import type { SwarmModel, WorkerRecord } from "../../store/model.js";
import { displayStatus, liveWorkers, openContextRequestFor, pipelineView, taskTotals } from "../../store/selectors.js";
import type { SwarmState } from "../../store/swarmStore.js";
import { plainAction, readableText, taskName, workerShortName } from "../../store/words.js";
import type { SceneSnapshot, WorkerSnapshot } from "../director/SceneDirector.js";
import { DESK_STATE_WORD, deskStateFor, type DeskState } from "./deskState.js";

export interface DeskLabel {
  readonly benchIndex: number;
  /** Null for an empty desk. */
  readonly workerId: string | null;
  readonly state: DeskState;
  readonly word: string;
  readonly name: string;
  readonly task: string;
  readonly now: string;
  readonly selected: boolean;
}

export interface CoordinatorLabel {
  readonly phase: string;
  readonly done: number;
  readonly total: number;
  readonly progress: string;
  readonly note: string;
  /** True when the note asks something of the user. */
  readonly alert: boolean;
}

export interface StageLabels {
  readonly desks: readonly DeskLabel[];
  readonly coordinator: CoordinatorLabel;
  /** One line when nothing runs, saying what starts it. Null while workers are at their desks. */
  readonly banner: string | null;
}

export const BANNER_NO_RUN = "Nothing is running. Press Start build on the Plan tab to put workers at these desks.";
export const BANNER_ALL_DONE = "All done. Start another build from the Plan tab.";
export const BANNER_IDLE = "No worker is busy right now.";

function nowLine(model: SwarmModel, worker: WorkerRecord, snap: WorkerSnapshot, state: DeskState): string {
  if (snap.phase === "swimToTable" || snap.phase === "requesting") {
    const topic = openContextRequestFor(model, worker.id)?.topic;
    if (snap.phase === "swimToTable" && topic === undefined) return "Heading to the coordinator";
    const readable = topic === undefined || topic.startsWith("Brief for ") ? null : readableText(topic);
    return readable === null ? "Getting its brief" : `Asking for ${readable}`;
  }
  if (snap.phase === "reporting") return "Handing in finished work";
  if (snap.phase === "receiving" || snap.phase === "swimToBench") return "Taking it back to the desk";
  if (state === "failed") {
    const failure = [...model.failures].reverse().find((f) => f.workerId === worker.id);
    const why = failure === undefined ? null : readableText(failure.error);
    const base = why === null ? "The task failed" : `Failed: ${why}`;
    return failure?.retrying === true ? `${base}. Trying again` : base;
  }
  if (state === "waiting") return "Waiting for your answer";
  if (state === "blocked") {
    const on = worker.waitingOn === null ? undefined : model.workers[worker.waitingOn.on];
    const reason = worker.waitingOn === null ? null : readableText(worker.waitingOn.reason);
    const who = on === undefined ? "Waiting" : `Waiting for ${workerShortName(model, on)}`;
    return reason === null ? who : `${who}: ${reason}`;
  }
  if (state === "done") {
    const done = [...model.completed].reverse().find((c) => c.workerId === worker.id);
    const summary = done === undefined ? null : readableText(done.summary);
    return summary === null || summary.length < 4 ? "Finished its task" : summary;
  }
  if (worker.lastAction !== null) return plainAction(worker.lastAction.verb, worker.lastAction.object);
  return state === "working" ? "Working" : "Getting ready";
}

function coordinatorLabel(state: SwarmState, snap: SceneSnapshot): CoordinatorLabel {
  const { model, ui } = state;
  const pipeline = pipelineView(model);
  const totals = taskTotals(model);
  const started = model.appliedCount > 0;
  const current = pipeline.steps.findIndex((step) => step.state === "current");
  const doneSteps = pipeline.steps.filter((step) => step.state === "done").length;
  const phase = !started
    ? "No run yet"
    : pipeline.complete
      ? `All ${String(pipeline.steps.length)} phases done`
      : `${pipeline.steps[current]?.label ?? ""} · phase ${String(current + 1)} of ${String(pipeline.steps.length)}`;
  const counted = totals.total > 0;
  const done = counted ? totals.done : doneSteps;
  const total = counted ? totals.total : pipeline.steps.length;
  const progress = !started
    ? ""
    : counted
      ? `${String(done)} of ${String(total)} started tasks done`
      : `${String(done)} of ${String(total)} phases done`;

  const question = model.questions[0];
  let note = "";
  let alert = false;
  if (question !== undefined) {
    note = `Needs your answer: ${question.text}`;
    alert = true;
  } else if (ui.replay !== null) {
    note = "Replay: this is the past, not the live run";
  } else if (ui.connection === "reconnecting") {
    note = "Reconnecting. This is the last state received";
  } else if (snap.standbyCount > 0) {
    const queued = new Set(snap.workers.filter((w) => w.phase === "standby").map((w) => w.id));
    const finished = liveWorkers(model).filter((w) => queued.has(w.id) && (displayStatus(w) === "done" || displayStatus(w) === "sleeping")).length;
    const rest = queued.size - finished;
    note = [finished > 0 ? `${String(finished)} finished` : "", rest > 0 ? `${String(rest)} waiting for a desk` : ""].filter(Boolean).join(", ") + " (not shown)";
  }
  return { phase, done, total, progress, note, alert };
}

export function buildStageLabels(state: SwarmState, snap: SceneSnapshot, deskCount: number): StageLabels {
  const { model, ui } = state;
  const seated = new Map<number, WorkerSnapshot>();
  for (const worker of snap.workers) {
    if (worker.benchIndex !== null && worker.phase !== "standby" && worker.phase !== "gone") seated.set(worker.benchIndex, worker);
  }
  const desks: DeskLabel[] = [];
  for (let benchIndex = 0; benchIndex < deskCount; benchIndex += 1) {
    const actor = seated.get(benchIndex);
    const worker = actor === undefined ? undefined : model.workers[actor.id];
    if (actor === undefined || worker === undefined || worker.removed) {
      desks.push({ benchIndex, workerId: null, state: "empty", word: DESK_STATE_WORD.empty, name: "", task: "", now: "", selected: false });
      continue;
    }
    const deskState = deskStateFor({ status: worker.status, verb: worker.lastAction?.verb ?? null, waitingOn: worker.waitingOn?.on ?? null });
    desks.push({
      benchIndex,
      workerId: worker.id,
      state: deskState,
      word: DESK_STATE_WORD[deskState],
      name: workerShortName(model, worker),
      task: taskName(model, worker),
      now: nowLine(model, worker, actor, deskState),
      selected: ui.selectedWorkerId === worker.id || ui.hoveredWorkerId === worker.id,
    });
  }
  const banner =
    liveWorkers(model).length > 0 ? null : model.appliedCount === 0 ? BANNER_NO_RUN : pipelineView(model).complete ? BANNER_ALL_DONE : BANNER_IDLE;
  return { desks, coordinator: coordinatorLabel(state, snap), banner };
}
