/** Leaf task synthesis: requirement grouping, slicing and merging to the wave ceiling. */

import { type CompiledTaskBrief, type MustBandOversizeRefusal } from "@ef-harness/planner";
import type {
  LeafTaskFeatureSummary,
  PlanningFeatureSpec,
  PlanningRequirementSpec,
} from "./planning-stage.js";

/** Prefix of planner-internal requirement group ids; never a requirement of record. */
const REQUIREMENT_GROUP_ID_PREFIX = "LEAFGROUP-";

export function isRequirementGroupId(id: string): boolean {
  return id.startsWith(REQUIREMENT_GROUP_ID_PREFIX);
}

/**
 * Allocates globally unique, short, canonical group ids (`LEAFGROUP-001`). Uniqueness really
 * matters: the id becomes a state.db node id and feeds `task-<feature>-<requirement>` task ids,
 * which the feature planner caps at canonical-node-id length.
 */
export function createRequirementGroupIdAllocator(taken: ReadonlySet<string>): () => string {
  let ordinal = 0;
  return () => {
    let candidate = "";
    do {
      ordinal += 1;
      candidate = `${REQUIREMENT_GROUP_ID_PREFIX}${String(ordinal).padStart(3, "0")}`;
    } while (taken.has(candidate));
    return candidate;
  };
}

/**
 * One synthesized leaf task: the requirement specs it implements plus how many slice tasks were
 * rolled into it. Group ids are allocated later, once the planner requirement is written.
 */
interface LeafRequirementGroup {
  readonly sliceKey: string;
  readonly requirements: readonly PlanningRequirementSpec[];
  readonly mergedFrom: number;
}

interface LeafTaskSynthesis {
  readonly leavesByFeature: ReadonlyMap<string, readonly LeafRequirementGroup[]>;
  readonly features: readonly LeafTaskFeatureSummary[];
  readonly sliceTaskCount: number;
  readonly leafTaskCount: number;
}

/**
 * Token cap for one leaf's MUST band, estimated from requirement text. The feature planner mixes
 * several requirements into one leaf requirement, so the estimate keeps that leaf inside the
 * slicer's MUST ceiling (Junior refuses above 3_000 tokens) instead of producing an oversized leaf.
 */
const LEAF_MUST_TOKEN_BUDGET = 1_500;

/**
 * Synthesizes one leaf per (feature × matrix/screen/flow) slice where the requirement cells carry
 * that grouping, then splits oversized slices and merges the smallest leaves until the wave fits
 * the total ceiling. Requirements are never dropped: every spec lands in exactly one leaf.
 */
export function synthesizeLeafTasks(args: {
  readonly features: readonly PlanningFeatureSpec[];
  readonly requirements: readonly PlanningRequirementSpec[];
  readonly perFeatureLeafBound: number;
  readonly maxLeafTasksTotal: number;
}): LeafTaskSynthesis {
  const leavesByFeature = new Map<string, LeafRequirementGroup[]>();
  const bases = new Map<
    string,
    {
      readonly sliceCount: number;
      readonly sliceTaskCount: number;
      readonly requirementCount: number;
    }
  >();

  for (const feature of args.features) {
    const own = args.requirements.filter((requirement) => requirement.featureId === feature.id);
    const slices = sliceFeatureRequirements(own);
    const candidates = slices.flatMap((slice) =>
      chunkSliceByMustBudget(slice.requirements).map((members) => ({
        sliceKey: slice.sliceKey,
        requirements: members,
        mergedFrom: 1,
      })),
    );
    const sliceTaskCount = candidates.length;
    mergeDownTo(candidates, args.perFeatureLeafBound);
    leavesByFeature.set(feature.id, candidates);
    bases.set(feature.id, {
      sliceCount: slices.length,
      sliceTaskCount,
      requirementCount: own.length,
    });
  }

  mergeWaveToCeiling(leavesByFeature, args.maxLeafTasksTotal);

  const features: LeafTaskFeatureSummary[] = [...bases.entries()].map(([featureId, base]) => ({
    featureId,
    sliceCount: base.sliceCount,
    sliceTaskCount: base.sliceTaskCount,
    leafTaskCount: leavesByFeature.get(featureId)?.length ?? 0,
    requirementCount: base.requirementCount,
  }));
  return {
    leavesByFeature,
    features,
    sliceTaskCount: features.reduce((sum, feature) => sum + feature.sliceTaskCount, 0),
    leafTaskCount: features.reduce((sum, feature) => sum + feature.leafTaskCount, 0),
  };
}

/**
 * Buckets a feature's requirement specs by the slice they describe: the contract, entity, screen
 * or route entry point, rule, or owning directory — whichever the spec-expansion cells carry. When
 * cells carry no grouping (all specs share one key) this is a single bucket, and the slice falls
 * back to contiguous chunks of the requirement list.
 */
function sliceFeatureRequirements(
  requirements: readonly PlanningRequirementSpec[],
): readonly {
  readonly sliceKey: string;
  readonly requirements: readonly PlanningRequirementSpec[];
}[] {
  const buckets = new Map<string, PlanningRequirementSpec[]>();
  for (const requirement of requirements) {
    const key = requirementSliceKey(requirement);
    const bucket = buckets.get(key);
    if (bucket) bucket.push(requirement);
    else buckets.set(key, [requirement]);
  }
  return [...buckets.entries()].map(([sliceKey, members]) => ({ sliceKey, requirements: members }));
}

function requirementSliceKey(requirement: PlanningRequirementSpec): string {
  const contractId = (requirement.contractId ?? "").trim();
  if (contractId.length > 0) return `contract:${contractId}`;
  const entityId = (requirement.entityId ?? "").trim();
  if (entityId.length > 0) return `entity:${entityId}`;
  const entryPoint = (requirement.entryPoint ?? "").trim();
  if (entryPoint.length > 0) return `flow:${entryPoint}`;
  const ruleId = (requirement.ruleId ?? "").trim();
  if (ruleId.length > 0) return `rule:${ruleId}`;
  const directory = requirementDirectory(requirement);
  if (directory.length > 0) return `dir:${directory}`;
  return "feature";
}

function requirementDirectory(requirement: PlanningRequirementSpec): string {
  const file = requirement.files?.[0];
  if (!file) return "";
  const normalized = file.replaceAll("\\", "/");
  const slash = normalized.lastIndexOf("/");
  return slash > 0 ? normalized.slice(0, slash) : "";
}

/** Splits one slice so no leaf's MUST band estimate exceeds the per-leaf token budget. */
function chunkSliceByMustBudget(
  requirements: readonly PlanningRequirementSpec[],
): readonly (readonly PlanningRequirementSpec[])[] {
  const chunks: PlanningRequirementSpec[][] = [];
  let current: PlanningRequirementSpec[] = [];
  let tokens = 0;
  for (const requirement of requirements) {
    const cost = estimateRequirementMustTokens(requirement);
    if (current.length > 0 && tokens + cost > LEAF_MUST_TOKEN_BUDGET) {
      chunks.push(current);
      current = [];
      tokens = 0;
    }
    current.push(requirement);
    tokens += cost;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

/** Conservative MUST-band estimate: the grouped requirement's text is the requirement text. */
function estimateRequirementMustTokens(requirement: PlanningRequirementSpec): number {
  const characters =
    requirement.title.length + requirement.ears.length + requirement.oracleSketch.length;
  return Math.max(1, Math.ceil(characters / 4));
}

function mergeDownTo(candidates: LeafRequirementGroup[], target: number): void {
  const floor = Math.max(1, target);
  while (candidates.length > floor) {
    if (!mergeSmallestAdjacent(candidates)) return;
  }
}

function mergeSmallestAdjacent(candidates: LeafRequirementGroup[]): boolean {
  let bestIndex = -1;
  let bestSize = Number.POSITIVE_INFINITY;
  for (let index = 0; index < candidates.length - 1; index += 1) {
    const left = candidates[index];
    const right = candidates[index + 1];
    if (!left || !right) continue;
    const size = left.requirements.length + right.requirements.length;
    if (size < bestSize) {
      bestSize = size;
      bestIndex = index;
    }
  }
  if (bestIndex < 0) return false;
  const left = candidates[bestIndex];
  const right = candidates[bestIndex + 1];
  if (!left || !right) return false;
  candidates.splice(bestIndex, 2, mergeLeaves(left, right));
  return true;
}

/**
 * Hard wave ceiling: while the plan has more leaves than `maxLeafTasksTotal`, merge the smallest
 * adjacent pair inside a single feature. Requirements and checks survive a merge untouched; the
 * merge is reported in the plan summary.
 */
function mergeWaveToCeiling(
  leavesByFeature: Map<string, LeafRequirementGroup[]>,
  maxLeafTasksTotal: number,
): void {
  let total = [...leavesByFeature.values()].reduce((sum, leaves) => sum + leaves.length, 0);
  while (total > maxLeafTasksTotal) {
    let bestFeature: string | null = null;
    let bestIndex = -1;
    let bestSize = Number.POSITIVE_INFINITY;
    for (const [featureId, leaves] of leavesByFeature) {
      for (let index = 0; index < leaves.length - 1; index += 1) {
        const left = leaves[index];
        const right = leaves[index + 1];
        if (!left || !right) continue;
        const size = left.requirements.length + right.requirements.length;
        if (size < bestSize) {
          bestSize = size;
          bestFeature = featureId;
          bestIndex = index;
        }
      }
    }
    if (bestFeature === null || bestIndex < 0) break;
    const leaves = leavesByFeature.get(bestFeature);
    const left = leaves?.[bestIndex];
    const right = leaves?.[bestIndex + 1];
    if (!leaves || !left || !right) break;
    leaves.splice(bestIndex, 2, mergeLeaves(left, right));
    total -= 1;
  }
}

function mergeLeaves(
  left: LeafRequirementGroup,
  right: LeafRequirementGroup,
): LeafRequirementGroup {
  return {
    sliceKey:
      left.sliceKey === right.sliceKey ? left.sliceKey : `${left.sliceKey} + ${right.sliceKey}`,
    requirements: [...left.requirements, ...right.requirements],
    mergedFrom: left.mergedFrom + right.mergedFrom,
  };
}

/**
 * One planner requirement that stands for several specs. The ids stay recoverable through
 * `memberIdsByGroupId`, so the compiled graph maps each group task back onto every member
 * requirement (and onto each member's visible and sealed checks).
 */
export function toGroupedRequirement(
  feature: PlanningFeatureSpec,
  groupId: string,
  groupIndex: number,
  groupCount: number,
  leaf: LeafRequirementGroup,
): PlanningRequirementSpec {
  const members = leaf.requirements;
  const first = members[0];
  const slug = (feature.slug ?? feature.id.replace(/^F-/, "")).toLowerCase();
  const defaultKind: "api" | "ui" =
    feature.surface === "api" || feature.surface === "cli" ? "api" : "ui";
  const kinds = new Set(members.map((member) => member.kind ?? defaultKind));
  const nodeKinds = new Set(members.map((member) => member.nodeKind ?? "spec_item"));
  const touches = [...new Set(members.flatMap((member) => member.touches ?? []))];
  const kind = kinds.size === 1 ? ([...kinds][0] ?? defaultKind) : defaultKind;
  return {
    id: groupId,
    featureId: feature.id,
    title: `${feature.title} slice ${String(groupIndex)}/${String(groupCount)}: ${String(members.length)} requirements${leaf.mergedFrom > 1 ? ` (${String(leaf.mergedFrom)} slices merged)` : ""}`,
    ears: members.map((member) => member.ears).join(" "),
    oracleSketch: `Verify the ${String(members.length)} grouped behaviors: ${members
      .map((member) => member.oracleSketch)
      .join(" ")}`,
    touches: touches.length > 0 ? touches : ["interactive_ui", "form_input"],
    trivial: members.every((member) => member.trivial === true),
    nodeKind: nodeKinds.size === 1 ? ([...nodeKinds][0] ?? "spec_item") : "spec_item",
    kind,
    entryPoint:
      first?.entryPoint ?? (kind === "api" ? `POST /api/${slug}` : "role=button[name=Save]"),
    files: [`src/${slug}/${groupId.toLowerCase()}.ts`],
    contractId: sharedMemberValue(members, (member) => member.contractId ?? null),
    entityId: sharedMemberValue(members, (member) => member.entityId ?? null),
    ruleId: sharedMemberValue(members, (member) => member.ruleId ?? null),
  };
}

/** Keeps a group's contract/entity/rule link only when every member agrees on it. */
function sharedMemberValue<T>(
  members: readonly PlanningRequirementSpec[],
  read: (member: PlanningRequirementSpec) => T,
): T | null {
  const first = members[0];
  if (!first) return null;
  const value = read(first);
  return members.every((member) => read(member) === value) ? value : null;
}

/**
 * Restores requirement-level traceability after grouping: a group id expands to its member specs,
 * a plain requirement id stays itself, and duplicates are dropped so one requirement cannot be
 * reported twice for the same task or check.
 */
export function expandRequirementIds(
  requirementIds: readonly string[],
  memberIdsByGroupId: ReadonlyMap<string, readonly string[]>,
): string[] {
  const expanded: string[] = [];
  const seen = new Set<string>();
  for (const requirementId of requirementIds) {
    for (const memberId of memberIdsByGroupId.get(requirementId) ?? [requirementId]) {
      if (seen.has(memberId)) continue;
      seen.add(memberId);
      expanded.push(memberId);
    }
  }
  return expanded;
}

export function isOversizeRefusal(
  value: CompiledTaskBrief | MustBandOversizeRefusal | null,
): value is MustBandOversizeRefusal {
  return value !== null && "code" in value && value.code === "MustBandOversizeRefusal";
}
