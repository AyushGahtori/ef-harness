/**
 * After the task author: a unit check that still does not fit its function's signature is changed by code, in the graph
 * the runner reads and in the feature plan the files are written from. No model call.
 */
import { repoProfile } from "@ef-harness/brownfield";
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
    let givenUp = 0;
    for (const check of task.checks) {
      const signature = signatureFor(check, exports);
      const fitted = signature === null ? null : fitCheck(check, signature);
      if (fitted === null) continue;
      const { note, ...example } = fitted;
      changed.set(check.id, example);
      if (note) givenUp += 1;
    }
    const row = planned.get(task.id);
    if (row && givenUp > 0) row.reviewNote = `${checksOf(givenUp, "task")} that the part exists, not what it answers: its planned example did not match.`;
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
  // One sentence for the whole plan; each task's note starts with its own count.
  const total = [...planned.values()].reduce((sum, task) => sum + (Number.parseInt(task.reviewNote ?? "", 10) || 0), 0);
  return total === 0 ? [] : [`${checksOf(total, "plan")} that a part of the app exists, not what it answers, because ${total === 1 ? "its planned example" : "their planned examples"} did not match that part.`];
}

const checksOf = (count: number, of: "task" | "plan"): string => `${String(count)} ${count === 1 ? "check" : "checks"} of this ${of} only ${count === 1 ? "confirms" : "confirm"}`;

/** Every text inside a stored value. */
function* textsIn(value: unknown): Generator<string> {
  if (typeof value === "string") yield value;
  else if (typeof value === "object" && value !== null) for (const item of Object.values(value)) yield* textsIn(item);
}

/** The same for a plan that was made before checks were compared: the signatures stand in the stored task briefs. */
export function fitStoredChecks(stateDb: ProjectStateDb): number {
  // An existing repository keeps its own checks: its signatures and layout are not the planner's.
  if (stateDb.mode === "readonly" || repoProfile.isExistingRepo(repoProfile.readRepoProfile(stateDb))) return 0;
  const read = (kind: string) =>
    (stateDb.writer.all("SELECT id, fields FROM nodes WHERE kind = ? AND status = 'active'", [kind]) as readonly { id: string; fields: string }[]).map((row) => ({
      id: row.id,
      fields: JSON.parse(row.fields) as Record<string, unknown>,
    }));
  const checks = read("check").filter((row) => row.fields.kind === "unit" && typeof row.fields.export === "string" && typeof row.fields.input === "string" && typeof row.fields.expected === "string" && typeof row.fields.assertion === "string");
  const tasks = read("task");
  // Every route exports GET or POST, so a signature is looked up by name and file: in the check's own task first.
  const given = tasks.map((task) => ({
    fields: task.fields,
    exports: [...textsIn(task.fields)].flatMap((text) => [...text.matchAll(/^(?:- )?exports function (\w+): (.+)$/gm)].map(([, name, signature]) => ({ name: name!, signature: signature! }))),
  }));
  const knownFor = (checkId: string, fields: Record<string, unknown>): { name: string; signature: string }[] => {
    const named = (list: typeof given) => list.flatMap((task) => task.exports).filter((item) => item.name === fields.export);
    const own = named(given.filter((task) => ((task.fields.brief_packet as { must?: readonly { id?: unknown }[] } | undefined)?.must ?? []).some((item) => item?.id === checkId)));
    return own.length > 0 ? own : named(given.filter((task) => writes(task.fields.write_scope, String(fields.entry_point ?? ""))));
  };
  const updates = checks.flatMap(({ id, fields }) => {
    const check = { id, kind: "unit", exportName: fields.export as string, input: fields.input as string, expected: fields.expected as string, assertion: fields.assertion as string };
    const signature = signatureFor(check, knownFor(id, fields));
    const fitted = signature === null ? null : fitCheck(check, signature);
    if (fitted === null) return [];
    const example = { ...fitted };
    delete example.note;
    return [{ op: "update" as const, id, class: "compatible" as const, fields: { ...fields, ...example } }];
  });
  // The worker reads the check in its brief, so a brief that still quotes the old one is brought in line too.
  const now = new Map([...checks, ...updates].map((row) => [row.id, row.fields.assertion as string] as const));
  const briefs = tasks.flatMap(({ id, fields }) => {
    const next = briefWith(fields, now);
    return next === null ? [] : [{ op: "update" as const, id, class: "compatible" as const, fields: next }];
  });
  if (updates.length + briefs.length > 0) {
    bindKnowledgeGraph(stateDb).commitChangeSet({ origin: "planner", author: "check-fit", summary: `${String(updates.length)} checks fitted to their signatures`, nodes: [...updates, ...briefs] });
  }
  return updates.length;
}

function writes(scope: unknown, file: string): boolean {
  return Array.isArray(scope) && scope.some((item) => typeof item === "string" && (item === file || (item.endsWith("/**") && file.startsWith(item.slice(0, -2)))));
}

/** A task's fields with each check quoted as it is now, or null when nothing changes. */
function briefWith(fields: Record<string, unknown>, now: ReadonlyMap<string, string>): Record<string, unknown> | null {
  const packet = fields.brief_packet as { readonly must?: unknown } | undefined;
  if (typeof packet !== "object" || packet === null || !Array.isArray(packet.must)) return null;
  let text = typeof fields.compiled_brief_text === "string" ? fields.compiled_brief_text : null;
  let changed = false;
  const must = (packet.must as readonly { readonly id?: unknown; readonly text?: unknown }[]).map((item) => {
    const wanted = typeof item?.id === "string" ? now.get(item.id) : undefined;
    if (wanted === undefined || typeof item.text !== "string" || item.text === wanted) return item;
    changed = true;
    const old = item.text;
    // Once in the numbered list, next to its id, and once in the list of checks, on a line of its own.
    text = text?.split(`${String(item.id)} ${old}\n`).join(`${String(item.id)} ${wanted}\n`).replace(`\n${old}\n`, () => `\n${wanted}\n`) ?? null;
    return { ...item, text: wanted };
  });
  if (!changed) return null;
  return { ...fields, brief_packet: { ...packet, must }, ...(text === null ? {} : { compiled_brief_text: text }) };
}
