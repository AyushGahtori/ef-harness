import type { HarnessdEvent } from "./harnessd/client.js";
import { activityLine, architectureLine } from "./live-progress.js";

/**
 * What the EF Brain model shows in the reasoning block while a turn runs (the owner's "Thinking" block).
 *
 * The block has two parts: a one-line header (the status, such as "Preparing your next question") and the model's own
 * streamed thoughts below it. The thoughts come from harnessd's `model.thinking.delta` events (`textDelta` carries the
 * provider's reasoning text, already redacted by the daemon). When a provider streams no reasoning, `outputDelta` (the
 * streamed draft text) is shown instead. Everything passes through `redactThought` once more before it reaches the chat.
 */

/**
 * Caps on the model's own text only. Status and progress lines (`ThinkingStream.status` and `line`) are never capped:
 * the person must still see what the backend is doing after a long run has used up the thought budget.
 */
/** Model text for the whole turn. */
export const THOUGHT_CHAR_CAP = 240_000;
/** Model text for one model call; a planning call's long reasoning is cut here, once, with a note. */
export const CALL_THOUGHT_CHAR_CAP = 8_000;
/** A structured call's drafting progress: at most one status line per call this often. */
export const DRAFT_TICK_MS = 15_000;

const rec = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});

/** Common key shapes, masked before any text reaches the transcript. A split key across two deltas is still caught by the daemon's redactor. */
const SECRET_PATTERNS: readonly (readonly [RegExp, string])[] = [
  [/\bsk-[A-Za-z0-9_-]{16,}/g, "[redacted key]"],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, "[redacted key]"],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, "[redacted key]"],
  [/\bBearer\s+[A-Za-z0-9._~+/-]{12,}/gi, "Bearer [redacted]"],
  [/\b(api[_-]?key|access[_-]?token|secret|password)(\s*[:=]\s*)\S+/gi, "$1$2[redacted]"],
];

export function redactThought(text: string): string {
  let out = text;
  for (const [pattern, replacement] of SECRET_PATTERNS) out = out.replace(pattern, replacement);
  return out;
}

/** A status label as the person reads it: no "Thinking —" prefix, no trailing dots, first letter capitalised. */
export function headerText(label: string): string {
  const text = label
    .trim()
    .replace(/^thinking\s*[—–-]\s*/iu, "")
    .replace(/\s*(\.{3}|…)$/u, "")
    .trim();
  return text.length === 0 ? "" : text.charAt(0).toUpperCase() + text.slice(1);
}

/** The status line an event stands for, or null when it is not a status event. */
export function statusHeader(event: HarnessdEvent): string | null {
  const payload = rec(event.payload);
  if (event.type === "discovery.activity" && payload.active === true && typeof payload.label === "string" && payload.label.length > 0) {
    // A long text being read also says how long it is.
    const size = payload.stage === "reading_text" && typeof payload.detail === "string" && payload.detail.length > 0 ? ` (${payload.detail})` : "";
    return headerText(payload.label) ? `${headerText(payload.label)}${size}` : null;
  }
  if (event.type === "pipeline.stage" && payload.status === "started" && typeof payload.stage === "string") {
    return headerText(`starting ${payload.stage.replaceAll("_", " ")}`);
  }
  // What the backend is doing now (contract 2a) and the architecture being ready (2c): one status line each.
  if (event.type === "pipeline.activity") return headerText(activityLine(payload) ?? "") || null;
  if (event.type === "canvas.architecture.published") return headerText(architectureLine(payload));
  return null;
}

/** Event types a follow turn prints through LiveProgress; the Thinking header skips them there so no line appears twice. */
const PLANNING_REPAIR_TYPES = new Set(["planning.repair.pass", "planning.gap", "planning.files_changed"]);
export const isLiveProgressType = (type: string): boolean =>
  type.startsWith("pipeline.") || type.startsWith("canvas.") || PLANNING_REPAIR_TYPES.has(type);

export interface ThoughtDelta {
  readonly kind: "reasoning" | "output";
  readonly text: string;
  /** The model call the text belongs to (`payload.callId`), when the event names one. */
  readonly callId?: string;
}

/** The model's own text in a `model.thinking.delta` event, or null when the event carries none. */
export function thoughtDelta(event: HarnessdEvent): ThoughtDelta | null {
  if (event.type !== "model.thinking.delta") return null;
  const payload = rec(event.payload);
  const callId = typeof payload.callId === "string" && payload.callId.length > 0 ? { callId: payload.callId } : {};
  if (typeof payload.textDelta === "string" && payload.textDelta.length > 0) return { kind: "reasoning", text: payload.textDelta, ...callId };
  if (typeof payload.outputDelta === "string" && payload.outputDelta.length > 0) return { kind: "output", text: payload.outputDelta, ...callId };
  return null;
}

/**
 * Progress of a structured call whose JSON is hidden: while the gate blocks its draft, one status line per call, at most
 * every `everyMs`, with the drafted size as a rough token count. Started and completed events set and clear the label.
 */
export class DraftTicker {
  private readonly calls = new Map<string, { label: string; blockedChars: number; lastTickAt: number }>();

  constructor(private readonly everyMs: number = DRAFT_TICK_MS) {}

  /** Records a call starting (its label, and the time the first tick is measured from) or completing (cleared). */
  observe(event: HarnessdEvent, now: number): void {
    const payload = rec(event.payload);
    const callId = typeof payload.callId === "string" ? payload.callId : "";
    if (event.type === "model.thinking.started") {
      const label = typeof payload.label === "string" && payload.label.length > 0 ? payload.label : typeof payload.role === "string" ? payload.role : "Model call";
      this.calls.set(callId, { label, blockedChars: 0, lastTickAt: now });
    } else if (event.type === "model.thinking.completed") {
      this.calls.delete(callId);
    }
  }

  /** Counts `chars` of blocked draft text; returns the tick line when one is due. */
  blocked(callId: string, chars: number, now: number): string | null {
    let call = this.calls.get(callId);
    if (!call) {
      call = { label: "Model call", blockedChars: 0, lastTickAt: now };
      this.calls.set(callId, call);
    }
    call.blockedChars += chars;
    if (now - call.lastTickAt < this.everyMs) return null;
    call.lastTickAt = now;
    return `${call.label}: drafting… ~${String(Math.round(call.blockedChars / 4))} tokens so far`;
  }
}

/**
 * Builds the reasoning text of one turn: header lines for status changes, the model's thoughts after them. `emit` gets
 * each piece in order. Streamed draft text is used only until the first reasoning arrives, so a provider that streams
 * reasoning is never mixed with its own draft.
 */
export class ThinkingStream {
  private header = "";
  private wrote = false;
  private atLineStart = true;
  private reasoningSeen = false;
  private modelChars = 0;
  private modelCapped = false;
  private readonly callChars = new Map<string, number>();
  private readonly callNoted = new Set<string>();

  constructor(private readonly emit: (text: string) => void) {}

  /** A status line. A repeat of the current status is not written again. Never capped. */
  status(header: string): void {
    if (header.length === 0 || header === this.header) return;
    this.header = header;
    this.line(header);
  }

  /** A status or progress line (a planning step, a file written, a model call). Never capped, never dropped. */
  line(text: string): void {
    const single = text.replace(/\s*\r?\n\s*/g, " ").trim();
    if (single.length === 0) return;
    this.write(`${this.wrote && !this.atLineStart ? "\n" : ""}${single}\n`);
  }

  /**
   * The model's own text, in arrival order. Capped per model call (`CALL_THOUGHT_CHAR_CAP`, one note per call) and for the
   * whole turn (`THOUGHT_CHAR_CAP`, one note). Status and progress lines are unaffected by either cap.
   */
  thought(delta: ThoughtDelta): void {
    if (delta.kind === "output" && this.reasoningSeen) return;
    if (delta.kind === "reasoning") this.reasoningSeen = true;
    if (this.modelCapped) return;
    const key = delta.callId ?? "";
    const text = redactThought(delta.text);
    const usedByCall = this.callChars.get(key) ?? 0;
    const room = Math.min(CALL_THOUGHT_CHAR_CAP - usedByCall, THOUGHT_CHAR_CAP - this.modelChars);
    const shown = text.slice(0, Math.max(0, room));
    if (shown.length > 0) {
      this.callChars.set(key, usedByCall + shown.length);
      this.modelChars += shown.length;
      this.write(shown);
    }
    if (shown.length === text.length) return;
    if (this.modelChars >= THOUGHT_CHAR_CAP) {
      this.modelCapped = true;
      this.line("[The rest of the thinking is not shown.]");
    } else if (!this.callNoted.has(key)) {
      this.callNoted.add(key);
      this.line("[more thinking from this call not shown]");
    }
  }

  private write(text: string): void {
    if (text.length === 0) return;
    this.emit(text);
    this.wrote = true;
    this.atLineStart = text.endsWith("\n");
  }
}
