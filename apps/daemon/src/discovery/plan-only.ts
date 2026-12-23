/** Situation 7: the owner wants the plan and no code. The mark is kept with the project until a build is approved. */
import type { ProjectStateDb } from "@ef-harness/db";
import { ApprovalGateStore } from "../pipeline/approval-gate.js";

export const META_PLAN_ONLY = "owner_plan_only";

const ASKS: readonly RegExp[] = [
  /\bplan[- ]only\b/i,
  /\b(?:only|just)\s+(?:(?:want|need|make|give|write|create|do)\s+(?:me\s+)?)?(?:a|the)\s+plan\b/i,
  /\b(?:only|just)\s+(?:the\s+)?plan(?:ning)?\s*(?:$|[.,;!]|for now\b|please\b)/i,
  /\bplan(?:ning)?\b[^.!?\n]{0,40}\b(?:no|without)\s+(?:any\s+|writing\s+)?(?:code|coding|building)\b/i,
  // Only when that is the whole wish: "don't build it with PHP" asks for code.
  /\b(?:don'?t|do not)\s+(?:write\s+(?:any\s+|the\s+)?code|code\s+(?:it|anything)|build\s+(?:it|anything))(?=\s*(?:$|[.,;!]|yet\b|for now\b|please\b))/i,
  /\bno\s+(?:code|coding)\s+(?:yet|for now|please)\b/i,
  /\b(?:solo|sólo|solamente)\s+(?:quiero\s+)?(?:el|un)\s+plan\b/i,
  /\b(?:seulement|juste)\s+(?:un|le)\s+plan\b/i,
  /\bnur\s+(?:einen|den|ein)\s+plan\b/i,
];

export function asksPlanOnly(text: string): boolean {
  return ASKS.some((pattern) => pattern.test(text));
}

/** Whether the message says nothing else, so it can be answered at once. "Just make the plan page simpler" is a change. */
export function saysOnlyPlanOnly(text: string): boolean {
  const rest = ASKS.reduce((left, pattern) => left.replace(pattern, " "), text.toLowerCase());
  return asksPlanOnly(text) && rest.replace(/\b(?:i|i'?d|we|please|just|only|want|would|like|need|for now|now|yet|thanks|thank you|ok|okay|and|but|so|the|a|me|it|code|plan|first|no|not|any)\b/g, "").replace(/[^\p{L}\p{N}]/gu, "") === "";
}

export function isPlanOnly(stateDb: ProjectStateDb): boolean {
  if (stateDb.getMeta(META_PLAN_ONLY) !== "1") return false;
  try {
    return !new ApprovalGateStore(stateDb).readState().approved;
  } catch {
    return true;
  }
}

export const PLAN_ONLY_NOTED = "Marked as plan only: you get the plan and no code is written. If you want the app built later, press 'Build this plan'.";

export function planFinishedText(tasks: number, folder: string): string {
  return `Your plan is finished: ${String(tasks)} task${tasks === 1 ? "" : "s"}. No code is written, as you asked. The plan files are in ${folder.replace(/[\\/]+$/, "")}/.ef-harness/plans. When you want the app built, press 'Build this plan'.`;
}
