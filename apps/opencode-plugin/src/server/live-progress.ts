import type { HarnessdEvent } from "./harnessd/client.js";
import { createPlanningRepairModel, type PlanningRepairBlock } from "../gui/view-model.js";
import { isOpenCard, type QuestionCard } from "./question-bridge.js";

/**
 * The live "what is it doing now" lines of a planning run, built from harnessd's events: the current step with a running
 * timer, the model calls inside it (started, finished with tokens), the soft-limit and restart notices, and how it ended.
 * Pure: `ingest` returns the lines to append to the Updates (reasoning) block; the caller decides where they go.
 * The daemon's heartbeat arrives every 5 s; a timer line is written at most every `timerEveryMs` so the block stays readable.
 */

const rec = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});

const STEP_NAMES: Record<string, string> = {
  spec_expansion: "Expanding the spec",
  research: "Researching",
  architecture: "Writing the architecture",
  planning: "Planning the tasks",
};

export const stepName = (stage: string): string => STEP_NAMES[stage] ?? `Working on ${stage.replaceAll("_", " ")}`;

/**
 * The line a failure shows. A missing provider key names the fix (B9.5): "Add your key in Settings under EF Harness, then press Retry",
 * not only "press Retry". Other messages stay as the backend wrote them.
 */
export function failureHint(message: string): string {
  if (/no enabled provider key/i.test(message)) {
    return "Add an API key or connect a subscription/CLI in EF Center → Connections (or Settings under EF Harness), then press Retry.";
  }
  if (/auth_required|not logged in|needs sign-in/i.test(message)) {
    return `${message} — Open EF Center → Connections to reconnect, then press Retry.`;
  }
  if (/quota_exhausted|plan allowance limit/i.test(message)) {
    return `${message} — Switch active subscription/API in EF Center → Connections, then press Retry.`;
  }
  return message;
}

/**
 * One `pipeline.activity` line (contract 2a): the daemon's plain-English text, or `Wrote <path>` for a file with no text.
 * "Step n of m:" is added only when the text does not already carry the counts. Null when there is nothing to say.
 */
export function activityLine(payload: Record<string, unknown>): string | null {
  const text = typeof payload.text === "string" ? payload.text.trim() : "";
  const path = typeof payload.path === "string" ? payload.path.trim() : "";
  let line = text.length > 0 ? text : payload.kind === "file" && path.length > 0 ? `Wrote ${path}` : "";
  if (line.length === 0) return null;
  const index = payload.index;
  const total = payload.total;
  if (typeof index === "number" && typeof total === "number" && total > 0 && index >= 1 && !line.includes(`${String(index)} of ${String(total)}`)) {
    line = `Step ${String(index)} of ${String(total)}: ${line}`;
  }
  return line.length > 160 ? `${line.slice(0, 159)}…` : line;
}

/** The architecture-ready line (contract 2c). Counts appear only when the payload has them. */
export function architectureLine(payload: Record<string, unknown>): string {
  const counts = [
    typeof payload.nodeCount === "number" ? `${String(payload.nodeCount)} components` : null,
    typeof payload.edgeCount === "number" ? `${String(payload.edgeCount)} links` : null,
  ].filter((part): part is string => part !== null);
  const summary = counts.length > 0 ? `: ${counts.join(", ")}` : "";
  return `Architecture ready${summary}. It is open in the Canvas panel (or type /canvas).`;
}

/** 2m 10s, 45s, 1h 05m. */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  if (total < 60) return `${String(total)}s`;
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  if (minutes < 60) return `${String(minutes)}m ${String(seconds).padStart(2, "0")}s`;
  return `${String(Math.floor(minutes / 60))}h ${String(minutes % 60).padStart(2, "0")}m`;
}

export type LiveEnd =
  | { readonly kind: "done"; readonly text: string; readonly ms: number }
  | { readonly kind: "failed"; readonly text: string }
  | { readonly kind: "question"; readonly text: string; readonly card: QuestionCard };

export interface LiveProgressOptions {
  readonly timerEveryMs?: number;
  /** Spend so far, for the cost tick. Null when unknown. */
  readonly costUsd?: () => number | null;
}

export class LiveProgress {
  private stage: string | null = null;
  private lastTimerAt = Number.NEGATIVE_INFINITY;
  private tokens = 0;
  private calls = 0;
  private ended: LiveEnd | null = null;
  private reopenReason: string | null = null;
  private lastLine: string | null = null;
  private readonly open = new Map<string, string>();
  private readonly timerEveryMs: number;
  private readonly repair = createPlanningRepairModel();

  constructor(private readonly options: LiveProgressOptions = {}) {
    this.timerEveryMs = options.timerEveryMs ?? 15_000;
  }

  /** The header block for this run's repair events: passes, gaps, files, and the stop card. */
  get repairBlock(): PlanningRepairBlock {
    return this.repair.block;
  }

  private task: { index: number; total: number } | null = null;

  /** The task the run is writing now, or null before any task event. */
  get taskProgress(): { readonly index: number; readonly total: number } | null {
    return this.task;
  }

  get currentStage(): string | null {
    return this.stage;
  }

  get result(): LiveEnd | null {
    return this.ended;
  }

  get totalTokens(): number {
    return this.tokens;
  }

  /** The lines for one event, in order. An activity line that repeats the line just written is dropped. */
  ingest(event: HarnessdEvent, nowMs: number = Date.now()): string[] {
    // The task being written ("Writing task 34 of 60"): the catch-up of a chat that attaches later reads it (B10).
    if (event.type === "pipeline.activity") {
      const payload = rec(event.payload);
      if (payload.kind === "task" && typeof payload.index === "number" && typeof payload.total === "number") {
        this.task = { index: payload.index, total: payload.total };
      }
    }
    const lines = this.linesFor(event, nowMs);
    const repeat = event.type === "pipeline.activity" && lines.length === 1 && lines[0] === this.lastLine;
    const fresh = repeat ? [] : lines;
    if (fresh.length > 0) this.lastLine = fresh.at(-1) ?? this.lastLine;
    return fresh;
  }

  private linesFor(event: HarnessdEvent, nowMs: number): string[] {
    const payload = rec(event.payload);
    const stage = typeof payload.stage === "string" ? payload.stage : "";
    const elapsed = typeof payload.elapsedMs === "number" ? payload.elapsedMs : null;
    switch (event.type) {
      case "pipeline.activity": {
        const line = activityLine(payload);
        return line === null ? [] : [line];
      }
      case "canvas.architecture.published":
        return [architectureLine(payload)];
      case "pipeline.stage": {
        if (stage === "discovery") return [];
        const status = payload.status;
        // The run's end states (B9.4): a failed or stopped stage ends the live view, and so does the plan being ready.
        // Without this the follow kept its spinner until the idle timer (30 min) closed it.
        if (status === "failed" || status === "stopped") {
          const already = this.repair.block.stopped !== null;
          const repairLines = this.repair.apply(event);
          const repairText = this.repair.block.stopped?.text ?? null;
          if (repairText) {
            this.ended = { kind: "failed", text: repairText };
            if (already) return [];
            return repairLines.length > 0 ? [...repairLines] : [repairText];
          }
          const message = typeof payload.message === "string" ? payload.message : typeof payload.reason === "string" ? payload.reason : "";
          const where = stage ? ` at ${stage.replaceAll("_", " ")}` : "";
          this.ended = { kind: "failed", text: `Planning stopped${where}${message ? `: ${failureHint(message)}` : "."}` };
          return [this.ended.text];
        }
        if (stage === "plan_preview" && status === "complete") {
          this.ended = { kind: "done", text: "The plan is ready.", ms: 0 };
          return [];
        }
        if (status === "started") {
          this.stage = stage;
          this.lastTimerAt = nowMs;
          this.ended = null;
          return [`${stepName(stage)}…`];
        }
        if (status === "running") {
          this.stage = stage;
          if (nowMs - this.lastTimerAt < this.timerEveryMs) return [];
          this.lastTimerAt = nowMs;
          return [this.timerLine(stage, elapsed)];
        }
        if (status === "slow") return [`${stepName(stage)} is taking longer than usual… still working${elapsed === null ? "" : ` (${formatElapsed(elapsed)} so far)`}.`];
        if (status === "retrying") return [typeof payload.message === "string" ? payload.message : `${stepName(stage)} stalled. Restarting only the stuck part; finished work is kept.`];
        if (status === "complete") {
          const took = elapsed === null ? "" : ` in ${formatElapsed(elapsed)}`;
          if (stage === "planning") this.ended = { kind: "done", text: `Planning finished${took}.`, ms: elapsed ?? 0 };
          return [`${stepName(stage).replace(/^Writing the /, "Wrote the ").replace(/^Planning the tasks/, "Planned the tasks")} — done${took}.`];
        }
        return [];
      }
      case "pipeline.plan_preview":
        this.ended = { kind: "done", text: "The plan is ready.", ms: 0 };
        return [];
      case "pipeline.reopen_discovery": {
        const reason = typeof payload.reason === "string" && payload.reason.trim().length > 0 ? payload.reason.trim() : null;
        if (reason !== null) this.reopenReason = reason;
        const card = payload.card as QuestionCard | null | undefined;
        if (isOpenCard(card)) {
          const text = reason ?? "I need one quick clarification before continuing.";
          this.ended = { kind: "question", text, card };
          return [text];
        }
        return reason ? [`Needs clarification: ${reason}`] : ["Needs one quick clarification before continuing."];
      }
      case "discovery.card": {
        const card = payload.card as QuestionCard | null | undefined;
        if (!isOpenCard(card)) return [];
        const text =
          this.reopenReason ??
          (card.questions.length === 1
            ? "I need one quick answer before continuing."
            : `I need ${String(card.questions.length)} quick answers before continuing.`);
        this.ended = { kind: "question", text, card };
        return [];
      }
      case "pipeline.failed": {
        const already = this.repair.block.stopped !== null;
        const repairLines = this.repair.apply(event);
        const repairText = this.repair.block.stopped?.text;
        const message = typeof payload.message === "string" ? payload.message : typeof payload.reason === "string" ? payload.reason : "unknown error";
        this.ended = {
          kind: "failed",
          text: repairText ?? `Planning stopped${stage ? ` at ${stage.replaceAll("_", " ")}` : ""}: ${failureHint(message)}`,
        };
        if (repairText && !already) return [...repairLines];
        return [];
      }
      case "planning.repair.pass":
      case "planning.gap":
      case "planning.files_changed":
        return [...this.repair.apply(event)];
      case "model.thinking.started": {
        const callId = typeof payload.callId === "string" ? payload.callId : "";
        const label = typeof payload.label === "string" && payload.label.length > 0 ? payload.label : typeof payload.role === "string" ? payload.role : "model";
        this.calls += 1;
        if (callId) this.open.set(callId, label);
        return [`Model call started: ${label}`];
      }
      case "model.thinking.completed": {
        const callId = typeof payload.callId === "string" ? payload.callId : "";
        const label = this.open.get(callId) ?? (typeof payload.feature === "string" ? payload.feature : "model call");
        this.open.delete(callId);
        const used = (typeof payload.reasoningTokens === "number" ? payload.reasoningTokens : 0) + (typeof payload.outputTokens === "number" ? payload.outputTokens : 0);
        this.tokens += used;
        const failed = payload.status === "failed";
        const cost = this.options.costUsd?.();
        // Unknown spend is null. A confirmed ledger zero is 0 and may read as $0.00. Never treat unknown as zero.
        const costText = typeof cost === "number" && Number.isFinite(cost) ? `, $${cost.toFixed(2)} so far` : "";
        const took = elapsed === null ? "" : ` in ${formatElapsed(elapsed)}`;
        return [`${failed ? "Model call failed" : "Model call finished"}: ${label}${took} (${String(used)} tokens, ${String(this.tokens)} total${costText})`];
      }
      default:
        return [];
    }
  }

  private timerLine(stage: string, elapsed: number | null): string {
    const base = `${stepName(stage)}… ${elapsed === null ? "" : formatElapsed(elapsed)}`.trimEnd();
    const cost = this.options.costUsd?.();
    const extra = [this.tokens > 0 ? `${String(this.tokens)} tokens` : "", typeof cost === "number" && Number.isFinite(cost) ? `$${cost.toFixed(2)}` : ""].filter((part) => part.length > 0);
    return extra.length > 0 ? `${base} (${extra.join(", ")})` : base;
  }
}
