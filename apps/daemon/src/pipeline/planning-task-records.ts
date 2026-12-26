/**
 * The task records a build reads (graph nodes, task_runtime rows and depends_on edges), brought in line with the final
 * feature plans.
 *
 * The feature planner records a feature's tasks as it writes them. The steps after it add tasks (a missing page,
 * contract or capability), add dependencies and give some tasks a new id. A build reads tasks and their order from the
 * records, not from the plan files, so anything left out here is never built, or built before what it needs.
 */
import { bindKnowledgeGraph, type ProjectStateDb } from "@ef-harness/db";
import {
  materialize,
  RelationsToEdgesNormalizer,
  type FeaturePlanDatabase,
  type FeaturePlanDocument,
  type PlannedTask,
} from "@ef-harness/planner";

export interface RecordedTasks {
  /** Tasks that had no record and now do. */
  readonly added: readonly string[];
  readonly dependencies: number;
  /** Records that a rename or a dropped feature left behind, now superseded. */
  readonly replaced: readonly string[];
}

/** Records what is missing. A task or dependency already recorded is left as it is. */
export function recordPlannedTasks(
  state: ProjectStateDb,
  featureDb: FeaturePlanDatabase,
  plans: readonly FeaturePlanDocument[],
  renames: readonly { readonly from: string; readonly to: string }[],
): RecordedTasks {
  const tasks = plans.flatMap((plan) => [...plan.tasks, plan.integration]);
  const planned = new Set(tasks.map((task) => task.id));
  const replaced = supersede(state, [...renames.map((rename) => rename.from), ...recordsOfDroppedFeatures(state), ...copiesOfDroppedItems(state), ...guessedEndpoints(state)].filter((id) => !planned.has(id)));
  const added: string[] = [];
  let dependencies = 0;

  featureDb.transaction(() => {
    const active = featureDb.activeIds();
    const checkIds = plans.flatMap((plan) => [plan.journeyCheck, ...[...plan.tasks, plan.integration].flatMap((task) => task.checks)]).map((check) => check.id);
    const coming = new Set([...active, ...planned, ...checkIds]);
    // A link to something with no record would abort the whole save, so it is left out.
    const keep = (ids: readonly string[]): string[] => ids.filter((id) => coming.has(id));
    const linkedCheck = <T extends { readonly requirementIds: readonly string[] }>(check: T): T => ({ ...check, requirementIds: keep(check.requirementIds) });
    // Dependencies are added below, for new and old tasks alike.
    const linked = (task: PlannedTask): PlannedTask => ({
      ...task,
      dependsOn: [],
      requirementIds: keep(task.requirementIds),
      contractIds: keep(task.contractIds),
      entityIds: keep(task.entityIds),
      checks: task.checks.map(linkedCheck),
    });
    const normalizer = new RelationsToEdgesNormalizer(featureDb);
    for (const plan of plans) {
      const missing = new Set([...plan.tasks, plan.integration].map((task) => task.id).filter((id) => !active.has(id)));
      if (missing.size === 0) continue;
      normalizer.commit(
        materialize({
          featureId: plan.featureId,
          featureTitle: plan.featureId,
          requirements: [],
          contracts: [],
          entities: [],
          plan: { ...plan, tasks: plan.tasks.map(linked), integration: linked(plan.integration), journeyCheck: linkedCheck(plan.journeyCheck) },
          sealed: [],
          includeTaskIds: missing,
          includeRequirementIds: new Set(),
        }),
      );
      added.push(...missing);
    }
    const recorded = new Set(featureDb.listEdges().filter((edge) => edge.type === "depends_on").map((edge) => `${edge.src}\u0000${edge.dst}`));
    for (const task of tasks) {
      for (const dependency of task.dependsOn) {
        const key = `${task.id}\u0000${dependency}`;
        if (recorded.has(key) || !coming.has(dependency)) continue;
        recorded.add(key);
        featureDb.insertEdge({ src: task.id, type: "depends_on", dst: dependency });
        dependencies += 1;
      }
    }
  });
  return { added, dependencies, replaced };
}

/** The saved plan files that belong to the newest design. The folder can still hold others, for example after a restore. */
export function plansOfDesign(state: ProjectStateDb, saved: readonly unknown[]): unknown[] {
  const gone = droppedFeatures(state);
  return saved.filter((plan) => !gone.has(String((plan as { readonly featureId?: unknown } | null)?.featureId)));
}

/** Features that the newest design no longer has. */
function droppedFeatures(state: ProjectStateDb): ReadonlySet<string> {
  const rows = state.writer.all("SELECT id FROM nodes WHERE kind = 'feature' AND status IN ('superseded', 'retired')") as readonly { readonly id: string }[];
  return new Set(rows.map((row) => row.id));
}

/**
 * Endpoints EF once guessed (`EP-…`): once the architect has written contracts, they say what the app answers.
 * One that a started task reads stays: its brief, and a repair of it, would otherwise lose the endpoint.
 */
function guessedEndpoints(state: ProjectStateDb): string[] {
  const rows = state.writer.all(
    `SELECT e.id AS id FROM nodes e
      WHERE e.kind = 'contract' AND e.status = 'active' AND e.id LIKE 'EP-%' AND json_extract(e.fields, '$.basis') = 'derived'
        AND EXISTS (SELECT 1 FROM nodes c WHERE c.kind = 'contract' AND c.status = 'active' AND c.id LIKE 'contract:%'
          AND json_extract(c.fields, '$.route') LIKE '/%')
        AND NOT EXISTS (SELECT 1 FROM edges l JOIN task_runtime tr ON tr.task = CASE WHEN l.src = e.id THEN l.dst ELSE l.src END
          WHERE l.valid_to_rev IS NULL AND (l.src = e.id OR l.dst = e.id) AND tr.state NOT IN ('DRAFTED', 'READY', 'SUPERSEDED'))`,
  ) as readonly { readonly id: string }[];
  return rows.map((row) => row.id);
}

/** The design's copy of a requirement (`SI-…`) that the plan no longer has would still say it is wanted. */
function copiesOfDroppedItems(state: ProjectStateDb): string[] {
  const rows = state.writer.all(
    `SELECT c.id AS id FROM nodes c JOIN nodes item ON item.id = substr(c.id, 4)
      WHERE c.kind = 'spec_item' AND c.status = 'active' AND c.id LIKE 'SI-%' AND item.kind = 'spec_item' AND item.status <> 'active'`,
  ) as readonly { readonly id: string }[];
  return rows.map((row) => row.id);
}

/** Tasks nobody started, of a dropped feature, and the checks of a dropped feature of which nothing was started. */
function recordsOfDroppedFeatures(state: ProjectStateDb): string[] {
  const rows = state.writer.all(
    `SELECT t.id AS id FROM nodes t JOIN nodes f ON f.id = json_extract(t.fields, '$.feature') AND f.kind = 'feature'
       LEFT JOIN task_runtime tr ON tr.task = t.id
      WHERE t.kind = 'task' AND t.status = 'active' AND f.status IN ('superseded', 'retired')
        AND json_extract(t.fields, '$.task_type') IS NOT NULL AND (tr.state IS NULL OR tr.state IN ('DRAFTED', 'READY'))`,
  ) as readonly { readonly id: string }[];
  const checks = state.writer.all(
    `SELECT c.id AS id FROM nodes c JOIN nodes f ON f.id = json_extract(c.fields, '$.feature') AND f.kind = 'feature'
      WHERE c.kind = 'check' AND c.status = 'active' AND f.status IN ('superseded', 'retired')
        AND NOT EXISTS (SELECT 1 FROM task_runtime tr JOIN nodes t ON t.id = tr.task
          WHERE tr.feature = f.id AND json_extract(t.fields, '$.task_type') IS NOT NULL AND tr.state NOT IN ('DRAFTED', 'READY', 'SUPERSEDED'))`,
  ) as readonly { readonly id: string }[];
  return [...rows, ...checks].map((row) => row.id);
}

/** Takes a renamed task's old record, and every link to or from it, out of the plan. */
function supersede(state: ProjectStateDb, ids: readonly string[]): string[] {
  const graph = bindKnowledgeGraph(state);
  const old = ids.flatMap((id) => {
    const node = graph.getNode(id);
    return node !== null && node.status === "active" ? [node] : [];
  });
  if (old.length === 0) return [];
  const gone = new Set(old.map((node) => node.id));
  const links = state.writer.all("SELECT src, type, dst FROM edges WHERE valid_to_rev IS NULL") as readonly { src: string; type: string; dst: string }[];
  graph.commitChangeSet({
    origin: "planner",
    author: "planning-task-records@1",
    summary: "tasks given a new id",
    nodes: old.map((node) => ({
      op: "update" as const,
      id: node.id,
      class: "compatible" as const,
      title: node.title,
      text: node.text,
      fields: node.fields,
      status: "superseded" as const,
    })),
    edges: links.filter((link) => gone.has(link.src) || gone.has(link.dst)).map((link) => ({ op: "retire" as const, src: link.src, type: link.type, dst: link.dst })),
  });
  // What nobody started is no longer waiting to be picked up either.
  for (const id of gone) {
    state.writer.run("UPDATE task_runtime SET state = 'SUPERSEDED' WHERE task = ? AND state IN ('DRAFTED', 'READY')", [id]);
  }
  return [...gone];
}
