/**
 * After the task author: a unit check that still does not fit its function's signature is changed by code, in the graph
 * the runner reads and in the feature plan the files are written from. No model call.
 */
import { fitCheck, signatureFor, type AuthorWorld, type FeaturePlanDocument, type TaskDetail } from "@ef-harness/planner";
import { bindKnowledgeGraph, type ProjectStateDb } from "@ef-harness/db";

type Mutable = { reviewNote?: string; checks: readonly { id: string; example: { input: string; expected: string; assertion: string } }[] };

export function fitPlanChecks(
  stateDb: ProjectStateDb,
  featurePlans: readonly FeaturePlanDocument[],
  world: AuthorWorld,
  details: ReadonlyMap<string, { readonly detail: TaskDetail }>,
): string[] {
  const planned = new Map(featurePlans.flatMap((plan) => [...plan.tasks, plan.integration]).map((task) => [task.id, task as unknown as Mutable] as const));
  const changed = new Map<string, { input: string; expected: string; assertion: string }>();
  for (const task of world.tasks) {
    const exports = details.get(task.id)?.detail.exports ?? [];
    const notes: string[] = [];
    for (const check of task.checks) {
      const signature = signatureFor(check, exports);
      const fitted = signature === null ? null : fitCheck(check, signature);
      if (fitted === null) continue;
      const { note, ...example } = fitted;
      changed.set(check.id, example);
      if (note) notes.push(note);
    }
    const row = planned.get(task.id);
    if (row && notes.length > 0) row.reviewNote = notes.join(" ");
  }
  if (changed.size > 0) {
    for (const task of planned.values()) {
      for (const check of task.checks) Object.assign(check.example, changed.get(check.id));
    }
    const rows = stateDb.writer.all("SELECT id, fields FROM nodes WHERE kind = 'check' AND status IN ('draft', 'active')") as readonly { id: string; fields: string }[];
    const updates = rows.flatMap((row) => {
      const example = changed.get(row.id);
      return example ? [{ op: "update" as const, id: row.id, class: "compatible" as const, fields: { ...(JSON.parse(row.fields) as Record<string, unknown>), ...example } }] : [];
    });
    if (updates.length > 0) {
      bindKnowledgeGraph(stateDb).commitChangeSet({ origin: "planner", author: "check-fit", summary: `${String(updates.length)} checks fitted to their signatures`, nodes: updates });
    }
  }
  return [...planned.values()].flatMap((task) => (task.reviewNote ? [task.reviewNote] : []));
}

/** Every text inside a stored value. */
function* textsIn(value: unknown): Generator<string> {
  if (typeof value === "string") yield value;
  else if (typeof value === "object" && value !== null) for (const item of Object.values(value)) yield* textsIn(item);
}

/** The same for a plan that was made before checks were compared: the signatures stand in the stored task briefs. */
export function fitStoredChecks(stateDb: ProjectStateDb): number {
  if (stateDb.mode === "readonly") return 0;
  const read = (kind: string) =>
    (stateDb.writer.all("SELECT id, fields FROM nodes WHERE kind = ? AND status = 'active'", [kind]) as readonly { id: string; fields: string }[]).map((row) => ({
      id: row.id,
      fields: JSON.parse(row.fields) as Record<string, unknown>,
    }));
  const checks = read("check").filter((row) => row.fields.kind === "unit" && typeof row.fields.export === "string" && typeof row.fields.input === "string" && typeof row.fields.expected === "string" && typeof row.fields.assertion === "string");
  if (checks.length === 0) return 0;
  const exports = new Map<string, string>();
  for (const task of read("task")) {
    for (const text of textsIn(task.fields)) {
      for (const [, name, signature] of text.matchAll(/^(?:- )?exports function (\w+): (.+)$/gm)) exports.set(name!, signature!);
    }
  }
  const known = [...exports].map(([name, signature]) => ({ name, signature }));
  const updates = checks.flatMap(({ id, fields }) => {
    const check = { id, kind: "unit", exportName: fields.export as string, input: fields.input as string, expected: fields.expected as string, assertion: fields.assertion as string };
    const signature = signatureFor(check, known);
    const fitted = signature === null ? null : fitCheck(check, signature);
    if (fitted === null) return [];
    const { note: _note, ...example } = fitted;
    return [{ op: "update" as const, id, class: "compatible" as const, fields: { ...fields, ...example } }];
  });
  if (updates.length > 0) {
    bindKnowledgeGraph(stateDb).commitChangeSet({ origin: "planner", author: "check-fit", summary: `${String(updates.length)} checks fitted to their signatures`, nodes: updates });
  }
  return updates.length;
}
