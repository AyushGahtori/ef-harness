/**
 * M5: which saved feature plans a new planning run may use again. A plan carried across a change is used only when
 * everything it was planned from is the same: the feature, its requirements, contracts, entities and the stack.
 */
import { createHash } from "node:crypto";
import type { DevCompletedFeature } from "../resume/checkpoint-store.js";

export function featureInputsHash(inputs: unknown): string {
  return createHash("sha256")
    // The owner's brief grows with every message; what a feature is planned from is its own part of the product plan.
    .update(JSON.stringify(inputs, (key, value: unknown) => (key === "owner_brief" ? undefined : typeof value === "bigint" ? String(value) : value)))
    .digest("hex")
    .slice(0, 24);
}

export function reusableFeaturePlans(
  cached: Readonly<Record<string, DevCompletedFeature>>,
  current: ReadonlyMap<string, { readonly hash: string; readonly groups: number }>,
): { readonly features: Record<string, DevCompletedFeature>; readonly groupIds: ReadonlySet<string> } {
  const features: Record<string, DevCompletedFeature> = {};
  const groupIds = new Set<string>();
  for (const [id, feature] of Object.entries(cached)) {
    const now = current.get(id);
    if (feature.carried && (now === undefined || now.hash !== feature.inputsHash || feature.groupIds?.length !== now.groups)) continue;
    features[id] = feature;
    // A reused plan cites its requirement groups by id, so it keeps those ids and nothing else is given them.
    if (now && feature.groupIds?.length === now.groups) for (const groupId of feature.groupIds) groupIds.add(groupId);
  }
  return { features, groupIds };
}
