/** What both walk-throughs share: one question to the reviewer, its findings, and what is kept for the plan preview. */
import type { ProjectStateDb } from "@ef-harness/db";
import { serializeForPrompt } from "../models/prompt-serialize.js";
import type { ModelGateway } from "../models/model-gateway.js";

export interface WalkFinding {
  readonly case: string;
  readonly step: string;
  readonly section: string;
  readonly problem: string;
  readonly change: string;
  readonly severity: "blocks" | "weak";
  readonly needsNewFeature: boolean;
}

export interface WalkRecord {
  readonly ran: boolean;
  /** Why the walk did not run. */
  readonly reason?: string;
  /** How many findings that stopped a case were repaired. */
  readonly repaired: number;
  /** Still wrong after the one repair. */
  readonly open: readonly WalkFinding[];
  /** Would need something outside version 1: never repaired. */
  readonly later: readonly WalkFinding[];
  /** Repairs that were not used, each with why. */
  readonly refused?: readonly string[];
}

export type WalkAsk = (input: unknown, label: string) => Promise<WalkFinding[] | { readonly failed: string }>;

export const MAX_FINDINGS = 10;
const META = "plan_review";
const text = (value: unknown, limit: number): string => (typeof value === "string" ? value.trim().slice(0, limit) : "");

/** Null when the answer is not a findings list: such a review did not run. */
export function parseFindings(parsed: unknown): WalkFinding[] | null {
  const list = (parsed as { findings?: unknown } | null | undefined)?.findings;
  if (!Array.isArray(list)) return null;
  const found = list.flatMap((item): WalkFinding[] => {
    const raw = (item ?? {}) as Record<string, unknown>;
    const problem = text(raw.problem, 300);
    const change = text(raw.change, 400);
    if (problem === "" || change === "") return [];
    return [{ case: text(raw.case, 80), step: text(raw.step, 160), section: text(raw.section, 80), problem, change, severity: raw.severity === "blocks" ? "blocks" : "weak", needsNewFeature: raw.needs_new_feature === true }];
  });
  // Blocking ones first, so the limit never drops one of them for a weak one.
  return [...found.filter((item) => item.severity === "blocks"), ...found.filter((item) => item.severity === "weak")].slice(0, MAX_FINDINGS);
}

/** One call to the reviewer in a fresh conversation. A failure is an answer, not an error, unless the run was stopped. */
export function walkAsk(
  gateway: ModelGateway | undefined,
  prompt: { readonly id: string; readonly version: string; readonly text: string },
  stage: "architecture" | "planning",
  signal?: AbortSignal,
): WalkAsk {
  return async (input, label) => {
    try {
      if (gateway === undefined || !gateway.routingSummary().configured) return { failed: "no model is set up" };
      const result = await gateway.adapterForRole("architect").completeJson({
        systemPrompt: prompt.text,
        promptVersion: `${prompt.id}@${prompt.version}`,
        messages: [{ role: "user", text: `<data source="walk">\n${serializeForPrompt(input)}\n</data>` }],
        stage,
        activityLabel: label,
        taskProfile: stage === "architecture" ? { kind: "architecture", criticality: "critical" } : { kind: "planning", criticality: "critical" },
        ...(signal ? { signal } : {}),
      });
      return parseFindings(result.parsed) ?? { failed: "the reviewer's answer could not be read" };
    } catch (error) {
      if (signal?.aborted) throw error;
      return { failed: "the reviewer could not be reached" };
    }
  };
}

export interface PlanReviewRecord {
  readonly architecture?: WalkRecord;
  readonly tasks?: WalkRecord;
  readonly checks?: readonly string[];
}

export function readPlanReview(stateDb: ProjectStateDb): PlanReviewRecord {
  try {
    return JSON.parse(stateDb.getMeta(META) ?? "{}") as PlanReviewRecord;
  } catch {
    return {};
  }
}

export function savePlanReview(stateDb: ProjectStateDb, part: keyof PlanReviewRecord, record: WalkRecord): void {
  stateDb.setMeta(META, JSON.stringify({ ...readPlanReview(stateDb), [part]: record }));
}

/** Checks that were changed because they did not fit their function. */
export function saveCheckNotes(stateDb: ProjectStateDb, checks: readonly string[]): void {
  stateDb.setMeta(META, JSON.stringify({ ...readPlanReview(stateDb), checks }));
}

/** What the plan preview says about the two walks, in plain words. */
export function reviewNotes(record: PlanReviewRecord): string[] {
  const notes: string[] = [];
  for (const [part, name] of [["architecture", "design"], ["tasks", "tasks"]] as const) {
    const walk = record[part];
    if (walk === undefined) continue;
    if (!walk.ran) notes.push(`The walk-through of the ${name} did not run: ${walk.reason ?? "unknown reason"}.`);
    for (const item of walk.open) notes.push(`${item.problem} Suggested change: ${item.change}`);
    for (const item of walk.later) notes.push(`Left for after version 1: ${item.problem}`);
    notes.push(...(walk.refused ?? []));
  }
  notes.push(...(record.checks ?? []));
  return notes.slice(0, 40).map((note) => note.slice(0, 500));
}
