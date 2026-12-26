/** M5: "This touches 2 of 8 features, 6 of 39 tasks." from the tasks the message was read to be about. */
export function affectedByChange(stateDb: ProjectStateDb, targets: readonly string[]): string {
  if (targets.length === 0) return "";
  const rows = stateDb.writer.all(
    "SELECT id, json_extract(fields, '$.feature') AS feature FROM nodes WHERE kind = 'task' AND status = 'active'",
  ) as readonly Record<string, unknown>[];
  const hit = rows.filter((row) => targets.includes(String(row.id)));
  if (hit.length === 0) return "";
  const features = (list: readonly Record<string, unknown>[]): number => new Set(list.map((row) => String(row.feature))).size;
  return `This touches ${String(features(hit))} of ${String(features(rows))} features, ${String(hit.length)} of ${String(rows.length)} tasks. `;
}

function featuresOf(stateDb: ProjectStateDb, targets: readonly string[]): ReadonlySet<string> {
  if (targets.length === 0) return new Set();
  const rows = stateDb.writer.all(
    "SELECT id, json_extract(fields, '$.feature') AS feature FROM nodes WHERE kind = 'task' AND status = 'active'",
  ) as readonly Record<string, unknown>[];
  return new Set(rows.filter((row) => targets.includes(String(row.id))).map((row) => String(row.feature)));
}

/**
 * B7: before a build exists, a requested change goes to the plan, not to plain chat. The request is recorded, the design
 * and plan are made again with it, and nothing is built until the person starts it.
 */
import crypto from "node:crypto";
import path from "node:path";
import { bindKnowledgeGraph, type ProjectStateDb } from "@ef-harness/db";
import { carryFeaturePlans, clearCheckpoint, loadCheckpoint } from "../resume/checkpoint-store.js";
import { DEFAULT_QUESTION, type Classification } from "./classify-message.js";
import { isPlanOnly } from "../discovery/plan-only.js";
import type { ActiveProjectRuntime } from "../project/project-runtime.js";
import { readResumeFacts } from "../resume/resume-reply.js";

/** The whole message only asks for the build to start. */
export const START_BUILD_WORDS =
  /^(?:(?:ok(?:ay)?|yes|great|good|now)[, ]+)?(?:please )?(?:(?:start|begin|run)(?: the)?(?: build(?:ing)?| coding)?|build(?: it| the app)?|go(?: ahead)?|do it|let'?s (?:go|build|start))(?: now| please)?\s*[.!]*$/i;

/** Typed words never start a build: the button does. Said without a model call, so the plan is never redone by mistake. */
export const HOW_TO_START = "Press the build button on the plan card, or type /build. Nothing has started yet.";

const ACKNOWLEDGES = /^(?:(?:ok(?:ay)?|great|nice|cool|good|perfect|awesome|fine)[,.! ]*)*(?:(?:that |this |it )?(?:all )?(?:looks?|sounds?|is) (?:good|great|fine|right|perfect)(?: to me)?|ok(?:ay)?|great|nice|cool|good|perfect|awesome|fine)(?:[,.! ]+(?:thanks?(?: you)?))?\s*[.!]*$/i;

/** The whole message only says the plan is all right. */
export const onlyAcknowledges = (text: string): boolean => ACKNOWLEDGES.test(text.split("\n[")[0]!.trim());

/** A question that cannot be read as an order: it opens with a question word and ends as a question. */
export const asksOnly = (text: string): boolean => /^(?!(?:what|how) about\b|why not\b)(?:how|what|why|where|when|which|who)\b[^.!]*\?$/i.test(text.split("\n[")[0]!.trim());

/** Planning states: there is no running or started build whose tasks a change could be made to. */
export function planIsRevisable(phase: string, buildApproved: boolean): boolean {
  if (phase === "stopped") return !buildApproved;
  return ["spec_expansion", "research", "architecture", "planning", "plan_preview"].includes(phase);
}

/** The change requests recorded for the plan, oldest first. The design and the task writer are given them. */
export function readPlanChanges(stateDb: ProjectStateDb): readonly { readonly id: string; readonly text: string }[] {
  try {
    const rows = stateDb.writer.all(
      "SELECT id, text FROM nodes WHERE kind = 'decision' AND status = 'active' AND json_extract(fields, '$.source') = 'plan_change' ORDER BY created_rev, id",
    ) as readonly Record<string, unknown>[];
    return rows.map((row) => ({ id: String(row.id), text: String(row.text) }));
  } catch {
    return [];
  }
}

/** A change that turns an earlier answer round waits here for a yes or no. It is asked once. */
const META_ASKED = "plan_change_asked";
const SAYS_YES = /^(?:yes|y|yes,? please|yes,? (?:change|replace) it|do it|go ahead)\s*[.!]*$/i;
const SAYS_NO = /^(?:no|n|no,? thanks|no,? keep it|keep it(?: as it was)?|cancel)\s*[.!]*$/i;

interface AskedChange {
  readonly words: string;
  readonly sorted: Classification;
  readonly open: boolean;
}

function askedChange(stateDb: ProjectStateDb): AskedChange | null {
  try {
    return JSON.parse(stateDb.getMeta(META_ASKED) || "null") as AskedChange | null;
  } catch {
    return null;
  }
}

/** True when the message answers that question, so no model has to read it. */
export function answersAskedChange(stateDb: ProjectStateDb, text: string): boolean {
  const words = text.split("\n[")[0]!.trim();
  return askedChange(stateDb)?.open === true && (SAYS_YES.test(words) || SAYS_NO.test(words));
}

const META_CHANGES_USED = "owner_plan_changes_used";

function usedChanges(stateDb: ProjectStateDb): string[] {
  try {
    return JSON.parse(stateDb.getMeta(META_CHANGES_USED) || "[]") as string[];
  } catch {
    return [];
  }
}

/** Called when a plan is finished, with the changes its writers were given. */
export function markPlanChangesUsed(stateDb: ProjectStateDb, ids: readonly string[]): void {
  if (ids.length > 0) stateDb.setMeta(META_CHANGES_USED, JSON.stringify([...new Set([...usedChanges(stateDb), ...ids])]));
}

/** A change is "waiting" until a finished plan has it. */
export function planChangeStates(stateDb: ProjectStateDb): { readonly id: string; readonly text: string; readonly state: "waiting" | "used" }[] {
  const used = new Set(usedChanges(stateDb));
  return readPlanChanges(stateDb).map((change) => ({ ...change, state: used.has(change.id) ? "used" : "waiting" }));
}

/** What a question typed while EF plans is answered from. Empty outside planning. */
export function planningNote(runtime: ActiveProjectRuntime, running: boolean): string {
  if (!["spec_expansion", "research", "architecture", "planning", "plan_preview", "stopped"].includes(runtime.phase)) return "";
  const facts: string[] = [];
  try {
    const resume = readResumeFacts(runtime, running);
    if (runtime.phase !== "plan_preview") facts.push(`Planning step: ${resume.label}.`);
    if (resume.totalFeatureCount > 0) facts.push(`${String(resume.cachedFeatureCount)} of ${String(resume.totalFeatureCount)} features are planned.`);
  } catch {
    // The state line still says the phase.
  }
  for (const change of planChangeStates(runtime.stateDb)) {
    facts.push(`Change the person asked for, ${change.state === "used" ? "now in the plan" : "saved and waiting for the new plan"}: "${change.text.slice(0, 200)}".`);
  }
  if (isPlanOnly(runtime.stateDb)) facts.push("This project is plan only: no code is written, so do not suggest building.");
  facts.push("Answer in the language of the person's message.");
  return facts.join(" ");
}

export interface PlanRevisionPipeline {
  isRunning(): boolean;
  stop(): Promise<unknown>;
  retry(options: { readonly wait: false }): Promise<unknown>;
}

export async function revisePlan(input: {
  readonly runtime: { readonly stateDb: ProjectStateDb; readonly stateDbPath: string; readonly workItemId: string };
  readonly text: string;
  readonly sorted: Classification;
  readonly pipeline: PlanRevisionPipeline;
  /** Saves a copy to go back to. Called only when something is about to change. */
  readonly beforeChange?: () => void;
}): Promise<{ readonly reply: string; readonly restarted: boolean }> {
  const { runtime, pipeline } = input;
  let words = input.text.trim();
  let sorted = input.sorted;
  const asked = askedChange(runtime.stateDb);
  const answered = answersAskedChange(runtime.stateDb, words);
  // Any other message closes the question: the person has moved on.
  if (asked?.open) runtime.stateDb.setMeta(META_ASKED, JSON.stringify({ ...asked, open: false }));
  if (answered) {
    if (SAYS_NO.test(words.split("\n[")[0]!.trim())) return { reply: "Kept as it was. Nothing has changed.", restarted: false };
    ({ words, sorted } = asked!);
  } else if (sorted.against !== undefined && asked?.words !== words) {
    // Said again after the question, the same words are taken as meant.
    runtime.stateDb.setMeta(META_ASKED, JSON.stringify({ words, sorted, open: true } satisfies AskedChange));
    return { reply: `Earlier you said: “${sorted.against}” You now ask: “${words.slice(0, 200)}” Shall the new one replace the earlier one? Say yes or no. Nothing has changed yet.`, restarted: false };
  }
  if (sorted.kind === "control") {
    const running = pipeline.isRunning();
    if (running) await pipeline.stop();
    return { reply: running ? "Planning stopped. Finished work is kept; press Retry to carry on." : "Nothing is running, so nothing was stopped.", restarted: false };
  }
  if (sorted.kind === "unclear") return { reply: `${sorted.question ?? DEFAULT_QUESTION} Nothing has changed yet.`, restarted: false };

  const id = `dec-user-change-${Date.now().toString(36)}-${crypto.randomBytes(3).toString("hex")}`;
  input.beforeChange?.();
  bindKnowledgeGraph(runtime.stateDb).commitChangeSet({
    origin: "chat",
    author: "user",
    summary: "user change request to the plan",
    createdAt: Date.now(),
    nodes: [
      {
        op: "create",
        id,
        kind: "decision",
        title: `Change request: ${words.slice(0, 80)}`,
        text: words,
        status: "active",
        fields: { basis: "explicit", source: "plan_change" },
      },
    ],
    edges: [],
  });
  const quoted = `“${words.slice(0, 200)}”`;
  // Counted before planning starts again and replaces the tasks.
  const touched = affectedByChange(runtime.stateDb, sorted.targets);
  const changed = featuresOf(runtime.stateDb, sorted.targets);
  try {
    if (pipeline.isRunning()) await pipeline.stop();
    // The spec and research are kept; the design and the plan are made again so the change is in them.
    const dir = path.dirname(runtime.stateDbPath);
    const loaded = loadCheckpoint(dir, runtime.workItemId);
    // M5: the features the change is about are planned again; the others may be used as they are. Something new is about
    // none of them. When a change to something there could not be tied to any task, every feature is planned again.
    if (loaded.ok && (changed.size > 0 || sorted.kind === "add")) {
      carryFeaturePlans(dir, loaded.checkpoint, { decisionsHash: loaded.checkpoint.decisionsHash, answers: loaded.checkpoint.answers, drop: changed, keep: ["spec_expansion", "research"] });
    } else clearCheckpoint(dir, runtime.workItemId, "architecture");
    await pipeline.retry({ wait: false });
  } catch (error) {
    const cause = error instanceof Error ? error.message : String(error);
    return { reply: `I saved your change ${quoted}, but planning could not be restarted: ${cause}`, restarted: false };
  }
  return {
    reply: `${touched}I added ${quoted} to the plan. The design, features and tasks are being made again with it; nothing is built until you press Start build. The change shows as waiting until the new plan has it.`,
    restarted: true,
  };
}
