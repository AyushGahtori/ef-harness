/**
 * V2 P1.1 — Adaptive Complexity-Scaled Planner Tier Classifier (`XS` / `S` / `M` / `L`).
 *
 * Matches planning ceremony weight and task granularity strictly to project size so
 * a 1-feature To-Do app no longer fragments into 15–20 serial micro-tasks while complex
 * multi-epic apps still decompose cleanly with bounded slice sizes.
 */

export type ComplexityTier = "XS" | "S" | "M" | "L";

export interface ComplexitySignals {
  readonly featureCount: number;
  readonly tableCount: number;
  readonly endpointCount: number;
  readonly filesTouched?: number;
  readonly hasAuth?: boolean;
  readonly hasMultiTenant?: boolean;
  readonly hasBackgroundJobs?: boolean;
  readonly existingRepo?: boolean;
}

export interface ComplexityTierPlan {
  readonly tier: ComplexityTier;
  readonly maxLeafTasksPerFeature: number;
  readonly maxLeafTasksTotal: number;
  readonly maxEstimatedLocPerSlice: number;
  readonly maxWritableFilesPerSlice: number;
  readonly targetPlanningCalls: readonly [number, number];
  readonly skipPhase0Scaffold: boolean;
  readonly preferVerticalSlices: boolean;
}

export function classifyComplexityTier(signals: ComplexitySignals): ComplexityTierPlan {
  const features = Math.max(0, Math.floor(signals.featureCount));
  const tables = Math.max(0, Math.floor(signals.tableCount));
  const endpoints = Math.max(0, Math.floor(signals.endpointCount));
  const files = signals.filesTouched ?? Infinity;

  // XS: tiny brownfield change or bugfix touching <= 3 files with no new tables or routes
  if (signals.existingRepo === true && files <= 3 && tables === 0 && endpoints === 0 && features <= 1) {
    return {
      tier: "XS",
      maxLeafTasksPerFeature: 1,
      maxLeafTasksTotal: 1,
      maxEstimatedLocPerSlice: 250,
      maxWritableFilesPerSlice: 3,
      targetPlanningCalls: [1, 2],
      skipPhase0Scaffold: true,
      preferVerticalSlices: true,
    };
  }

  // L: complex / multi-epic (>6 features, multi-tenant, >10 tables, or background jobs + auth)
  if (
    features > 6 ||
    tables > 10 ||
    signals.hasMultiTenant === true ||
    (signals.hasBackgroundJobs === true && signals.hasAuth === true && features >= 4)
  ) {
    return {
      tier: "L",
      maxLeafTasksPerFeature: 4,
      maxLeafTasksTotal: 24,
      maxEstimatedLocPerSlice: 500,
      maxWritableFilesPerSlice: 6,
      targetPlanningCalls: [20, 35],
      skipPhase0Scaffold: signals.existingRepo === true,
      preferVerticalSlices: true,
    };
  }

  // S: simple greenfield app (1–2 features, <=3 DB tables, <=8 endpoints, no auth/multi-tenant)
  if (features <= 2 && tables <= 3 && endpoints <= 8 && signals.hasAuth !== true && signals.hasBackgroundJobs !== true) {
    return {
      tier: "S",
      maxLeafTasksPerFeature: 2,
      maxLeafTasksTotal: 4,
      maxEstimatedLocPerSlice: 450,
      maxWritableFilesPerSlice: 6,
      targetPlanningCalls: [4, 8],
      skipPhase0Scaffold: signals.existingRepo === true,
      preferVerticalSlices: true,
    };
  }

  // M: standard full-stack app (3–6 features, auth/storage, 4–10 tables)
  return {
    tier: "M",
    maxLeafTasksPerFeature: 2,
    maxLeafTasksTotal: 12,
    maxEstimatedLocPerSlice: 500,
    maxWritableFilesPerSlice: 6,
    targetPlanningCalls: [10, 18],
    skipPhase0Scaffold: signals.existingRepo === true,
    preferVerticalSlices: true,
  };
}
