import { z } from "zod";

/**
 * V2 P1.2 — Contract-First Single Source of Truth (`PlanBundleV2`).
 *
 * Emitted by the architect as one strict structured bundle and formally validated
 * (DAG acyclicity, disjoint parallel write scopes, contract producer reachability,
 * and tier depth caps) BEFORE spawning coding workers.
 */

export const ComplexityTierSchema = z.enum(["XS", "S", "M", "L"]);
export type ComplexityTierV2 = z.infer<typeof ComplexityTierSchema>;

export const SliceKindSchema = z.enum(["vertical", "backend", "frontend", "repair"]);
export type SliceKindV2 = z.infer<typeof SliceKindSchema>;

export const PlanSliceV2Schema = z.object({
  sliceId: z.string().min(1),
  featureId: z.string().min(1),
  kind: SliceKindSchema,
  dependsOn: z.array(z.string().min(1)),
  writeScope: z.array(z.string().min(1)).min(1),
  consumesContracts: z.array(z.string().min(1)),
  producesContracts: z.array(z.string().min(1)),
  requirementIds: z.array(z.string().min(1)).min(1),
  acceptanceTestFiles: z.object({
    visible: z.array(z.string().min(1)),
    hidden: z.array(z.string().min(1)),
  }),
  journeyIds: z.array(z.string().min(1)),
});

export const PlanBundleV2Schema = z.object({
  tier: ComplexityTierSchema,
  constitution: z.object({
    stack: z.string().min(1),
    securityBaseline: z.object({
      requireAuthOnMutations: z.boolean(),
      cspPolicy: z.string(),
      rlsTables: z.array(z.string()),
    }),
    designTokens: z.record(z.string(), z.string()),
    nonGoals: z.array(z.string()),
  }),
  files: z.object({
    schemaSql: z.string(),
    contractsTs: z.string(),
    stateMachinesTs: z.string(),
  }),
  slices: z.array(PlanSliceV2Schema).min(1),
});

export type PlanSliceV2 = z.infer<typeof PlanSliceV2Schema>;
export type PlanBundleV2 = z.infer<typeof PlanBundleV2Schema>;

export interface PlanBundleValidationIssue {
  readonly code:
    | "duplicate_slice_id"
    | "missing_dependency"
    | "cycle_detected"
    | "parallel_write_scope_overlap"
    | "unresolved_contract"
    | "tier_depth_exceeded";
  readonly message: string;
  readonly sliceIds: readonly string[];
}

export interface PlanBundleValidationResult {
  readonly ok: boolean;
  readonly maxDepth: number;
  readonly issues: readonly PlanBundleValidationIssue[];
}

function normalizeScope(entry: string): string {
  return entry.replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/+$/, "");
}

/** Conservative glob/prefix overlap check for two POSIX writeScope entries. */
function scopesOverlap(aRaw: string, bRaw: string): boolean {
  const a = normalizeScope(aRaw);
  const b = normalizeScope(bRaw);
  if (a === b) return true;
  const aPrefix = a.replace(/\/\*\*$/, "").replace(/\/\*$/, "");
  const bPrefix = b.replace(/\/\*\*$/, "").replace(/\/\*$/, "");
  if (a.endsWith("/**") && (b === aPrefix || b.startsWith(`${aPrefix}/`))) return true;
  if (b.endsWith("/**") && (a === bPrefix || a.startsWith(`${bPrefix}/`))) return true;
  if (a.endsWith("/*") && b.startsWith(`${aPrefix}/`) && !b.slice(aPrefix.length + 1).includes("/")) return true;
  if (b.endsWith("/*") && a.startsWith(`${bPrefix}/`) && !a.slice(bPrefix.length + 1).includes("/")) return true;
  return false;
}

/**
 * Validates a `PlanBundleV2` structurally before coding:
 * 1. Unique slice IDs and valid dependency references
 * 2. Acyclic dependency graph + exact DAG depth (S/M tiers must have depth <= 2)
 * 3. Disjoint writeScope across all slices that may execute in parallel
 * 4. Every consumed contract is produced by an upstream slice or declared in `contractsTs`
 */
export function validatePlanBundleV2(bundle: PlanBundleV2): PlanBundleValidationResult {
  const issues: PlanBundleValidationIssue[] = [];
  const byId = new Map<string, PlanSliceV2>();
  for (const slice of bundle.slices) {
    if (byId.has(slice.sliceId)) {
      issues.push({
        code: "duplicate_slice_id",
        message: `Duplicate sliceId "${slice.sliceId}"`,
        sliceIds: [slice.sliceId],
      });
    } else {
      byId.set(slice.sliceId, slice);
    }
  }

  for (const slice of bundle.slices) {
    for (const dep of slice.dependsOn) {
      if (!byId.has(dep)) {
        issues.push({
          code: "missing_dependency",
          message: `Slice "${slice.sliceId}" depends on unknown slice "${dep}"`,
          sliceIds: [slice.sliceId, dep],
        });
      }
    }
  }

  // Compute ancestors and DAG depth via DFS with cycle detection.
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const ancestors = new Map<string, Set<string>>();
  const depth = new Map<string, number>();

  const dfs = (id: string, stack: string[]): number => {
    if (visited.has(id)) return depth.get(id) ?? 0;
    if (visiting.has(id)) {
      issues.push({
        code: "cycle_detected",
        message: `Dependency cycle detected involving "${id}" (${[...stack, id].join(" -> ")})`,
        sliceIds: [...stack, id],
      });
      return 0;
    }
    visiting.add(id);
    const slice = byId.get(id);
    const anc = new Set<string>();
    let best = 0;
    if (slice) {
      for (const dep of slice.dependsOn) {
        if (!byId.has(dep)) continue;
        const d = dfs(dep, [...stack, id]);
        best = Math.max(best, d + 1);
        anc.add(dep);
        for (const grand of ancestors.get(dep) ?? []) anc.add(grand);
      }
    }
    visiting.delete(id);
    visited.add(id);
    ancestors.set(id, anc);
    depth.set(id, best);
    return best;
  };

  let maxDepth = 0;
  for (const slice of bundle.slices) {
    maxDepth = Math.max(maxDepth, dfs(slice.sliceId, []));
  }

  // Enforce S/M tier depth <= 2 (prevents long horizontal serial chains).
  if ((bundle.tier === "XS" && maxDepth > 0) || ((bundle.tier === "S" || bundle.tier === "M") && maxDepth > 2)) {
    issues.push({
      code: "tier_depth_exceeded",
      message: `Tier ${bundle.tier} DAG depth is ${String(maxDepth)} (limit is ${bundle.tier === "XS" ? "0" : "2"})`,
      sliceIds: bundle.slices.map((s) => s.sliceId),
    });
  }

  // Check disjoint writeScope across all potentially parallel pairs (neither is an ancestor of the other).
  for (let i = 0; i < bundle.slices.length; i += 1) {
    for (let j = i + 1; j < bundle.slices.length; j += 1) {
      const a = bundle.slices[i]!;
      const b = bundle.slices[j]!;
      if (ancestors.get(a.sliceId)?.has(b.sliceId) || ancestors.get(b.sliceId)?.has(a.sliceId)) continue;
      const hit = a.writeScope.find((sa) => b.writeScope.some((sb) => scopesOverlap(sa, sb)));
      if (hit !== undefined) {
        issues.push({
          code: "parallel_write_scope_overlap",
          message: `Parallel slices "${a.sliceId}" and "${b.sliceId}" overlap on writeScope "${hit}"`,
          sliceIds: [a.sliceId, b.sliceId],
        });
      }
    }
  }

  // Contract reachability: every consumed contract must be produced by an ancestor slice or declared in contractsTs.
  const contractsText = bundle.files.contractsTs;
  for (const slice of bundle.slices) {
    const upstreamProduced = new Set<string>(slice.producesContracts);
    for (const ancId of ancestors.get(slice.sliceId) ?? []) {
      for (const c of byId.get(ancId)?.producesContracts ?? []) upstreamProduced.add(c);
    }
    for (const needed of slice.consumesContracts) {
      if (!upstreamProduced.has(needed) && !contractsText.includes(needed)) {
        issues.push({
          code: "unresolved_contract",
          message: `Slice "${slice.sliceId}" consumes contract "${needed}" not produced upstream or declared in contractsTs`,
          sliceIds: [slice.sliceId],
        });
      }
    }
  }

  return {
    ok: issues.length === 0,
    maxDepth,
    issues,
  };
}
