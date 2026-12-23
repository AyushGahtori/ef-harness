/**
 * P1: what a changed answer makes stale. Each saved stage depends on the answers it uses: the requirements, research and
 * design use the answers about what the app does; an answer about how it looks only reaches the feature plans that draw it.
 */
import { createHash } from "node:crypto";
import type { DevCompletedFeature, DevPipelineCheckpoint } from "./checkpoint-store.js";

export interface SettledAnswer {
  readonly id: string;
  readonly criterion: string;
  readonly value: string;
}

/** What a checkpoint remembers about the answers it was built from: a hash per answer, never the answer itself. */
export type AnswerMarks = Readonly<Record<string, { readonly hash: string; readonly criterion: string }>>;

export interface LookOnlyChange {
  readonly changed: readonly SettledAnswer[];
  readonly redo: readonly string[];
  readonly kept: number;
}

const LOOK = /(^|\.)(ui|design|brand|style|visual)\.|theme|colou?r|font|typograph|logo|look_and_feel/i;
const LOOK_WORDS = /\b(theme|colou?rs?|fonts?|typography|logo|dark mode|light mode|look and feel|styling)\b/i;

export function readSettledAnswers(stateDb: { writer: { all: (sql: string) => readonly unknown[] } }): SettledAnswer[] {
  let rows: readonly Record<string, unknown>[] = [];
  try {
    rows = stateDb.writer.all("SELECT id, text, fields FROM nodes") as readonly Record<string, unknown>[];
  } catch {
    return [];
  }
  const out: SettledAnswer[] = [];
  for (const row of rows) {
    if (typeof row.id !== "string" || typeof row.fields !== "string") continue;
    let fields: Record<string, unknown>;
    try {
      fields = JSON.parse(row.fields) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (fields?.status !== "settled") continue;
    const criterion = typeof fields.criterion === "string" ? fields.criterion : typeof fields.criterionId === "string" ? fields.criterionId : "";
    const value = typeof fields.value === "string" ? fields.value : typeof row.text === "string" ? row.text : "";
    out.push({ id: row.id, criterion, value });
  }
  return out;
}

export function answerMarks(answers: readonly SettledAnswer[]): AnswerMarks {
  return Object.fromEntries(
    answers.map((answer) => [answer.id, { hash: createHash("sha256").update(answer.value).digest("hex").slice(0, 16), criterion: answer.criterion }]),
  );
}

/**
 * Non-null when every difference between the two sets of answers is about the look. Anything else (an answer about what
 * the app does, or a checkpoint from before answers were remembered) returns null: everything is planned again.
 */
export function lookOnlyChange(checkpoint: DevPipelineCheckpoint, now: readonly SettledAnswer[]): LookOnlyChange | null {
  const before = checkpoint.answers;
  if (!before || !checkpoint.stages.spec_expansion || !checkpoint.stages.architecture?.accepted) return null;
  const marks = answerMarks(now);
  const ids = new Set([...Object.keys(before), ...Object.keys(marks)]);
  const changedIds = [...ids].filter((id) => before[id]?.hash !== marks[id]?.hash);
  if (changedIds.length === 0 || !changedIds.every((id) => LOOK.test(marks[id]?.criterion ?? before[id]!.criterion) || LOOK.test(id))) return null;

  const completed = Object.entries(checkpoint.stages.planning?.completedFeatures ?? {});
  let redo = completed.filter(([, feature]) => mentionsLook(feature)).map(([id]) => id);
  // No feature plan speaks of the look: the first screen feature owns the app's shell and theme, so it takes the change.
  if (redo.length === 0 && completed.length > 0) redo = [completed.map(([id]) => id).sort()[0]!];
  return { changed: now.filter((answer) => changedIds.includes(answer.id)), redo, kept: completed.length - redo.length };
}

function mentionsLook(feature: DevCompletedFeature): boolean {
  const tasks = [...(feature.featurePlan.tasks ?? []), feature.featurePlan.integration].filter(Boolean);
  return LOOK_WORDS.test(JSON.stringify([feature.featurePlan.featureId, tasks], (_key, value: unknown) => (typeof value === "bigint" ? String(value) : value)));
}

/** The saved work for the new answers: requirements and design stay, the stale feature plans are dropped. */
export function applyLookChange(
  checkpoint: DevPipelineCheckpoint,
  change: LookOnlyChange,
  decisionsHash: string,
  now: readonly SettledAnswer[],
): DevPipelineCheckpoint {
  const spec = checkpoint.stages.spec_expansion!;
  const byCriterion = new Map(change.changed.map((answer) => [answer.criterion, answer.value]));
  const completed = { ...(checkpoint.stages.planning?.completedFeatures ?? {}) };
  for (const id of change.redo) delete completed[id];
  const planning = { ...(checkpoint.stages.planning ?? {}), completedFeatures: completed };
  delete (planning as { completedAt?: number }).completedAt;
  delete (planning as { completedFeatureIds?: readonly string[] }).completedFeatureIds;
  return {
    ...checkpoint,
    decisionsHash,
    answers: answerMarks(now),
    stages: {
      ...checkpoint.stages,
      spec_expansion: {
        ...spec,
        expandedSpec: {
          ...spec.expandedSpec,
          decisions: (spec.expandedSpec.decisions ?? []).map((decision) => {
            const value = byCriterion.get(decision.criterionId);
            return value === undefined ? decision : { ...decision, value };
          }),
          rules: [
            ...(spec.expandedSpec.rules ?? []).filter((rule) => !rule.id.startsWith("look:")),
            ...change.changed.map((answer) => ({ id: `look:${answer.criterion || answer.id}`, text: `The user now wants: ${answer.value}` })),
          ],
        },
      },
      planning,
    },
  } as DevPipelineCheckpoint;
}

/**
 * The line shown before a replan. The money figure is what planning has cost so far, scaled by the part being redone, so it
 * is a ceiling rather than a quote; it is left out when nothing has been charged (a subscription).
 */
export function replanNotice(input: { readonly change: LookOnlyChange | null; readonly features: number; readonly spentMicroUsd: number }): string {
  const { change, features, spentMicroUsd } = input;
  const share = change && features > 0 ? change.redo.length / features : 1;
  const usd = (spentMicroUsd / 1_000_000) * share;
  const cost = usd >= 0.01 ? ` Rough cost: up to $${usd.toFixed(2)}.` : "";
  if (change) {
    return `Your changed answer is about the look. This changes ${String(change.redo.length)} of ${String(features)} features; the requirements, the design and the other ${String(change.kept)} feature plans are kept.${cost}`;
  }
  const reuse = features > 0 ? ` Of the ${String(features)} feature plans, those the change does not touch are used again.` : "";
  return `Your changed answer affects what the app does, so the requirements and the design are made again.${reuse} The earlier work is saved and comes back if you change the answer back.${cost}`;
}
