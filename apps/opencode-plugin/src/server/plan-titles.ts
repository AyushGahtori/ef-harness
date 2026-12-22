import type { HarnessdClient } from "./harnessd/client.js";

const rec = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});

/** Task and feature ids to their titles, from `plan.get`. Empty when the plan cannot be read. */
export async function planTitles(client: Pick<HarnessdClient, "call">): Promise<ReadonlyMap<string, string>> {
  const titles = new Map<string, string>();
  try {
    const plan = rec(rec(await client.call("plan.get", {}, { timeoutMs: 15_000 })).plan);
    for (const [list, key] of [[plan.tasks, "taskId"], [plan.features, "id"]] as const) {
      for (const entry of Array.isArray(list) ? list : []) {
        const row = rec(entry);
        if (typeof row[key] === "string" && typeof row.title === "string" && row.title) titles.set(row[key], row.title);
      }
    }
  } catch {
    // Ids are shown instead.
  }
  return titles;
}
