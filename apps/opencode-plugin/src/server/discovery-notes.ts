import type { DiscoveryNotes, PlanChange, TakenFromText } from "../rpc.js";

/**
 * The parts of harnessd's `sections.discovery` that no narrower call reports: answers read out of the owner's own text,
 * changes asked for while planning, and "plan only". They are only in `snapshot.get`.
 */

const rec = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});
const list = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.map(rec) : []);
const str = (value: unknown): string => (typeof value === "string" ? value : "");

export function readDiscoveryNotes(snapshot: unknown): DiscoveryNotes {
  const discovery = rec(rec(rec(snapshot).sections).discovery);
  const takenFromText: TakenFromText[] = list(discovery.takenFromText)
    .filter((row) => str(row.criterionId).length > 0)
    .map((row) => ({
      criterionId: str(row.criterionId),
      criterionLabel: str(row.criterionLabel) || "Answer",
      value: str(row.value),
      from: str(row.from) || "your text",
      quote: str(row.quote),
    }));
  const planChanges: PlanChange[] = list(discovery.planChanges)
    .filter((row) => str(row.text).length > 0)
    .map((row) => ({ id: str(row.id), text: str(row.text), state: row.state === "used" ? "used" : "waiting" }));
  return { planOnly: discovery.planOnly === true, takenFromText, planChanges };
}

/** True when the owner asked for a plan and no code. An unreadable snapshot says false: the usual wording. */
export async function isPlanOnlyProject(client: { call(method: string, params: Record<string, unknown>, options: { timeoutMs: number }): Promise<unknown> }): Promise<boolean> {
  try {
    return readDiscoveryNotes(await client.call("snapshot.get", {}, { timeoutMs: 15_000 })).planOnly;
  } catch {
    return false;
  }
}
