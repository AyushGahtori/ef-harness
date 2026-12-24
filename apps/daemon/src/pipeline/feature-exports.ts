import type { FeaturePlanDocument } from "@ef-harness/planner";

export interface IndexExportResult {
  readonly plans: FeaturePlanDocument[];
  /** One line for each name that was imported and not given out, naming both tasks. */
  readonly findings: readonly string[];
}

/**
 * A feature talks to another only through that feature's index. A name a task imports and the index does not list is
 * added to the index, so the two tasks are written to agree.
 */
export function exportThroughIndex(plans: readonly FeaturePlanDocument[]): IndexExportResult {
  const added = new Map<string, string[]>();
  const findings: string[] = [];
  for (const plan of plans) {
    for (const task of [...plan.tasks, plan.integration]) {
      for (const consume of task.consumes ?? []) {
        const other = plans.find((item) => item.featureId === consume.feature);
        // A feature whose index lists nothing has no public face to hold it to.
        if (other === undefined || other === plan || !other.integration.exports?.length) continue;
        const given = added.get(other.featureId) ?? [];
        if (other.integration.exports.includes(consume.export) || given.includes(consume.export)) continue;
        const maker = other.tasks.find((item) => item.exports?.includes(consume.export));
        if (maker === undefined) continue;
        added.set(other.featureId, [...given, consume.export]);
        findings.push(`${task.id} imports ${consume.export} from ${other.featureId}, but ${other.integration.id} did not export it (${maker.id} makes it). It is now exported from that index.`);
      }
    }
  }
  if (added.size === 0) return { plans: [...plans], findings };
  return {
    plans: plans.map((plan) => {
      const names = added.get(plan.featureId);
      return names ? { ...plan, integration: { ...plan.integration, exports: [...(plan.integration.exports ?? []), ...names] } } : plan;
    }),
    findings,
  };
}
