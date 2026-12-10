import type { DiscoveryQaEntry, EfStatus } from "../rpc.js";
import { budgetText, phaseLabel } from "./view-model.js";

/**
 * What the EF section at the top of OpenCode's Context tab shows, as plain functions of the panel's data, so the wording
 * is tested without a window (the section itself is in context-panel.tsx).
 */

/** The fill bar's percentage, or null when harnessd has not reported one. */
export function fillPercent(fill: number | null): number | null {
  if (fill === null || !Number.isFinite(fill)) return null;
  return Math.round(Math.min(1, Math.max(0, fill)) * 100);
}

export function fillLine(fill: number | null): string {
  const percent = fillPercent(fill);
  return percent === null ? "Context: not reported yet" : `Context ${String(percent)}% full`;
}

/** "MVP · Planning": the project stage and the phase, each only when known. */
export function stageAndPhaseLine(status: EfStatus): string {
  const parts: string[] = [];
  if (status.discovery) parts.push(status.discovery.stageLabel);
  const phase = phaseLabel(status.phase);
  if (phase) parts.push(phase);
  return parts.length > 0 ? parts.join(" · ") : "Stage not set";
}

/**
 * The build cost, the same figure the "Team · Workers · $0.02" chip shows: the spend, and the limit when one is set.
 */
export function costLine(status: EfStatus): string {
  return budgetText(status.budget);
}

export interface QuestionRow {
  readonly criterionId: string;
  readonly question: string;
  /** The answer, or "Waiting for an answer" while the question is open. */
  readonly answer: string;
  readonly waiting: boolean;
  /** Short tags: "Recommended", "Chosen for you", "Must-ask". */
  readonly marks: readonly string[];
}

/** One row per question, in the order harnessd lists them. */
export function questionRows(entries: readonly DiscoveryQaEntry[]): QuestionRow[] {
  return entries.map((entry) => {
    const waiting = entry.answer.length === 0;
    const marks: string[] = [];
    if (entry.recommended) marks.push("Recommended");
    if (entry.source === "message") marks.push("From your message");
    if (entry.chosenForYou) marks.push("Chosen for you");
    if (entry.mustAsk) marks.push("Must-ask");
    return {
      criterionId: entry.criterionId,
      question: entry.question.length > 0 ? entry.question : entry.criterionId,
      answer: waiting ? "Waiting for an answer" : entry.answer,
      waiting,
      marks,
    };
  });
}

/**
 * The text a Change answer box sends: trimmed, and refused when empty or longer than harnessd accepts. The reason is what
 * the box says instead of sending.
 */
export function answerDraft(
  text: string,
):
  | { readonly ok: true; readonly freeText: string }
  | { readonly ok: false; readonly reason: string } {
  const freeText = text.trim();
  if (freeText.length === 0) return { ok: false, reason: "Type the answer first." };
  if (freeText.length > 4_000)
    return { ok: false, reason: "The answer is longer than 4000 characters." };
  return { ok: true, freeText };
}
