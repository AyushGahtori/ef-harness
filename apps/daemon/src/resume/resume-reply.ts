/**
 * The chat reply when a stopped planning run is resumed: what was running and what comes next (B9.2). Read only: it reads
 * the plan snapshot and the checkpoint file, and calls no model. Output example:
 * "Resuming planning: 5 of 7 features done, re-planning Product catalog and Onboarding profile."
 */
import { dirname } from "node:path";
import type { ActiveProjectRuntime } from "../project/project-runtime.js";
import { inspectResumeSummary, loadCheckpoint } from "./checkpoint-store.js";
import { readPersistedPlan } from "../pipeline/pipeline-plan-snapshot.js";

export interface ResumeFacts {
  readonly nextStage: string;
  /** The resume label of the next stage, as the status line shows it, such as "Research" or "Coding (Task 3/9)". */
  readonly label: string;
  readonly cachedFeatureCount: number;
  readonly totalFeatureCount: number;
  /** Titles of the planned features with no checkpoint yet, in plan order. */
  readonly remainingFeatureTitles: readonly string[];
}

/** Reads the resume facts of one project. Read only: no write, no model call. `inFlight` is true while a run is live. */
export function readResumeFacts(runtime: ActiveProjectRuntime, inFlight: boolean): ResumeFacts {
  const summary = inspectResumeSummary(runtime, inFlight);
  const plan = readPersistedPlan(runtime.stateDb);
  const checkpoint = loadCheckpoint(dirname(runtime.stateDbPath), runtime.workItemId);
  const done = new Set(checkpoint.ok ? Object.keys(checkpoint.checkpoint.stages.planning?.completedFeatures ?? {}) : []);
  const remainingFeatureTitles = (plan.features ?? []).filter((feature) => !done.has(feature.id)).map((feature) => feature.title);
  return {
    nextStage: summary.nextStage,
    label: summary.label,
    cachedFeatureCount: summary.cachedFeatureCount,
    totalFeatureCount: summary.totalFeatureCount,
    remainingFeatureTitles,
  };
}

/** "A", "A and B", or "A, B and 2 more". Empty for no titles. */
export function featureNameList(titles: readonly string[]): string {
  if (titles.length === 0) return "";
  if (titles.length === 1) return titles[0]!;
  if (titles.length === 2) return `${titles[0]} and ${titles[1]}`;
  return `${titles[0]}, ${titles[1]} and ${titles.length - 2} more`;
}

/**
 * The note the chat model gets first while planning is stopped (B11): it cannot change how planning runs, so a chat
 * message that is not a resume must not claim it will. The resume is the Retry button or "continue".
 */
export const PLANNING_STOPPED_NOTE =
  "Planning is stopped. You cannot change how planning runs. To resume, the user presses Retry or types continue. Answer questions only.";

/** What the chat model always gets first. Without it, a request to build something was answered with the code itself. */
export const CHAT_NOTE =
  "You are the chat of EF Harness. Never write the project's code or files in your reply: EF's workers write the code after planning, with /build. A request for a different product belongs in a new chat, where it can get its own project.";

/** What is true right now (M3), so a reply never says something runs when nothing does. */
export function statusNote(state: { readonly phase: string; readonly running: string; readonly lastError: string | null }): string {
  const running = state.running === "idle" ? "Nothing is running." : `Running now: ${state.running}.`;
  const error = state.lastError ? ` The last thing that failed: ${state.lastError.slice(0, 300)}` : "";
  return `Project state: ${state.phase.replaceAll("_", " ")}. ${running}${error} Say only what this state supports. Never say work is running, retrying or finished unless this note says so.`;
}

/** The chat prompt: the notes first (the stopped one while planning is stopped, B11), then the chat history unchanged. */
export function chatPromptMessages<T extends { readonly role: "system" | "user" | "assistant" | "tool"; readonly text: string }>(
  lines: readonly T[],
  stopped: boolean,
  status?: string,
): Array<{ readonly role: "system" | "user" | "assistant" | "tool"; readonly text: string }> {
  const history = lines.map((line) => ({ role: line.role, text: line.text }));
  const notes = [{ role: "system" as const, text: CHAT_NOTE }, ...(stopped ? [{ role: "system" as const, text: PLANNING_STOPPED_NOTE }] : []), ...(status ? [{ role: "system" as const, text: status }] : [])];
  return [...notes, ...history];
}

/**
 * The lead sentence of the reply, read before the restart changes the checkpoint. A read that fails gives the plain
 * sentence: the restart itself must not wait on a summary (B9.2).
 */
export function resumeLead(runtime: ActiveProjectRuntime, inFlight: boolean): string {
  try {
    return resumeReplyText(readResumeFacts(runtime, inFlight));
  } catch {
    return "Resuming planning from where it stopped.";
  }
}

/** The first sentence of the resume reply, from the facts: what was running and what comes next. */
export function resumeReplyText(facts: ResumeFacts): string {
  if (facts.nextStage === "planning" && facts.totalFeatureCount > 0) {
    const names = featureNameList(facts.remainingFeatureTitles);
    const rest = names.length > 0 ? `, re-planning ${names}` : "";
    return `Resuming planning: ${facts.cachedFeatureCount} of ${facts.totalFeatureCount} features done${rest}.`;
  }
  if (facts.nextStage === "planning") return "Resuming planning from where it stopped.";
  return facts.label.trim().length > 0 ? `Resuming from ${facts.label.toLowerCase()}.` : "Resuming from where it stopped.";
}

const LEADING_RESUME_CHANGE =
  /^(?:please\s+)?(?:\/?retry|continue|resume|go\s+on|keep\s+going|carry\s+on|try\s+again)(?:\s+(?:planning|from\s+where\s+it\s+stopped))?\s*(?:[,;:]\s*|\s+)(?:(?:but|and|however|except|instead|also|please)\s+)*(.+)$/i;

const TRAILING_RESUME_CHANGE =
  /^(.+?)\s*(?:[,;:]\s*|\s+)(?:and\s+|then\s+)?(?:please\s+)?(?:\/?retry|continue|resume|try\s+again)(?:\s+(?:planning|from\s+where\s+it\s+stopped))?[.!]?$/i;

/**
 * Extracts a change/instruction attached to a resume command while planning is stopped, e.g.
 * "continue, but change this feature to use dark mode" or "use sqlite instead and retry".
 * Returns null for questions or plain messages that do not ask to continue/retry.
 */
export function parseResumeWithChange(text: string): { readonly change: string } | null {
  const trimmed = text.trim();
  if (trimmed.length === 0 || trimmed.endsWith("?")) return null;
  const leading = LEADING_RESUME_CHANGE.exec(trimmed);
  if (leading?.[1]) {
    const change = leading[1].trim().replace(/^[,;:\s-]+/, "").trim();
    if (change.length >= 3 && !/^(please|pls|now|planning|it|from where it stopped)[.!]?$/i.test(change)) {
      return { change };
    }
  }
  const trailing = TRAILING_RESUME_CHANGE.exec(trimmed);
  if (trailing?.[1]) {
    const change = trailing[1].trim().replace(/[,;:\s-]+$/, "").trim();
    if (change.length >= 3 && !/^(please|pls|ok|okay|yes|just)$/i.test(change)) {
      return { change };
    }
  }
  return null;
}
