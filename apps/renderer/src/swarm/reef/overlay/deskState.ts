/**
 * What one desk is showing. One function decides it for both the pixel art (sign and light) and the label (word), so the
 * shape, the light and the word always agree.
 */
export type DeskState = "empty" | "idle" | "working" | "checking" | "waiting" | "blocked" | "failed" | "done";

export const DESK_STATE_WORD: Readonly<Record<DeskState, string>> = {
  empty: "Empty",
  idle: "Ready",
  working: "Working",
  checking: "Checking",
  waiting: "Needs you",
  blocked: "Blocked",
  failed: "Failed",
  done: "Done",
};

export interface DeskFacts {
  readonly status: string;
  readonly verb: string | null;
  /** A worker id, "user", or null. */
  readonly waitingOn: string | null;
}

export function deskStateFor(facts: DeskFacts): DeskState {
  if (facts.status === "error") return "failed";
  if (facts.status === "done") return "done";
  if (facts.waitingOn === "user") return "waiting";
  if (facts.waitingOn !== null || facts.status === "waiting") return "blocked";
  if (facts.status === "working") return facts.verb === "Test" ? "checking" : "working";
  return "idle";
}
