/** The plan's answer to a move made twice, taken from the contracts and the architect's state machines. */
import { repeatedMoves, settleRepeatedMoves, type FeaturePlanDocument, type UnsettledMove } from "@ef-harness/planner";
import type { ProjectStateDb } from "@ef-harness/db";
import type { PlanningContractSpec } from "./planning-stage.js";

const UNSETTLED = "plan_unsettled_moves";

/** The lines that could not be corrected, for the walk to settle. */
export function readUnsettledMoves(stateDb: Pick<ProjectStateDb, "getMeta">): UnsettledMove[] {
  try {
    return JSON.parse(stateDb.getMeta(UNSETTLED) || "[]") as UnsettledMove[];
  } catch {
    return [];
  }
}

export function settlePlanMoves(
  stateDb: ProjectStateDb,
  plans: readonly FeaturePlanDocument[],
  contracts: readonly PlanningContractSpec[],
): { readonly plans: FeaturePlanDocument[]; readonly changed: string[] } {
  const rows = stateDb.writer.all("SELECT fields FROM nodes WHERE status = 'active' AND json_extract(fields, '$.arch_role') = 'state_machine'") as readonly { fields: string }[];
  const machines = rows.flatMap((row) => {
    const fields = JSON.parse(row.fields) as { table?: unknown; entity?: unknown; states?: unknown };
    return typeof fields.table === "string" && Array.isArray(fields.states) ? [{ table: fields.table, entity: String(fields.entity ?? ""), states: fields.states.map(String) }] : [];
  });
  const moves = repeatedMoves(machines, contracts);
  const changed: string[] = [];
  const left: UnsettledMove[] = [];
  const settled = plans.map((plan) => {
    const result = settleRepeatedMoves([...plan.tasks, plan.integration], moves, (table) => machines.find((machine) => machine.table.toLowerCase() === table.toLowerCase())?.entity);
    left.push(...result.left);
    if (result.changed.length === 0) return plan;
    changed.push(...result.changed);
    return { ...plan, tasks: result.tasks.slice(0, -1), integration: result.tasks.at(-1)! };
  });
  stateDb.setMeta(UNSETTLED, JSON.stringify(left));
  return { plans: settled, changed };
}
