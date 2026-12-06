import { stage0GlobToRegExp } from "@ef-harness/worker-loop";

/**
 * Stage 0 planning rules that need no model:
 * - reform 1 (contract-first freeze): contract files are written once, before a parallel wave;
 * - reform 2 (cohesion-first slicing): tasks that share files never run side by side;
 * - reform 5 (micro-wave CI): at most 3/5/8 branches stay unlanded before the next dispatch.
 */
export type SizingTier = "S" | "M" | "L";

export const MAX_UNLANDED_WAVE_BRANCHES: Readonly<Record<SizingTier, number>> = { S: 3, M: 5, L: 8 };

/** Default globs for shared contract surfaces: types, schemas, DDL, RPC tables, prompt ids. */
export const DEFAULT_CONTRACT_GLOBS: readonly string[] = [
  "**/contracts/**",
  "**/shared-contracts/**",
  "**/*.schema.ts",
  "**/schemas/**",
  "**/types.ts",
  "**/migrations/**",
  "schema/**",
  "**/*.sql",
  "**/rpc/**",
  "**/ipc/**",
  "**/prisma/schema.prisma",
];

/** Tier from observed size: S is 1-4 branches in at most one package, L is 36+ or more than 8 packages. */
export function sizingTierFor(input: { readonly branches: number; readonly packages: number }): SizingTier {
  if (input.branches >= 36 || input.packages > 8) return "L";
  if (input.branches <= 4 && input.packages <= 1) return "S";
  return "M";
}

export interface MicroWaveDecision {
  /** May the scheduler start another parallel branch now? */
  readonly mayDispatch: boolean;
  /** Should the merge queue drain before anything else is dispatched? */
  readonly landFirst: boolean;
  readonly limit: number;
  readonly unlanded: number;
}

export function microWaveDecision(unlanded: number, tier: SizingTier, limitOverride?: number): MicroWaveDecision {
  const limit = Math.max(1, limitOverride ?? MAX_UNLANDED_WAVE_BRANCHES[tier]);
  return { mayDispatch: unlanded < limit, landFirst: unlanded >= limit, limit, unlanded };
}

export interface PlannedTaskShape {
  readonly id: string;
  /** Tasks with the same wave number may run in parallel. */
  readonly wave: number;
  readonly writeScope: readonly string[];
  readonly dependsOn?: readonly string[];
}

export type WaveShapeFindingKind = "shared_files_fuse" | "shared_file_chain" | "unfrozen_contract";

export interface WaveShapeFinding {
  readonly kind: WaveShapeFindingKind;
  readonly wave: number;
  readonly taskIds: readonly string[];
  readonly paths: readonly string[];
  readonly suggestion: string;
}

export interface FreezeProposal {
  readonly wave: number;
  /** A single-writer prep task that commits these contract paths before the wave branches. */
  readonly contractPaths: readonly string[];
  readonly fromTaskIds: readonly string[];
}

export interface WaveShapeReport {
  readonly findings: readonly WaveShapeFinding[];
  readonly freezeProposals: readonly FreezeProposal[];
}

/**
 * Audits a planned task graph for the shapes that produced most cross-branch seams:
 * two parallel tasks writing the same files, and contract files written inside a parallel wave.
 * Scope entries ending in `/**` or `/` are directories; two scopes overlap when one covers the other.
 */
export function auditWaveShape(
  tasks: readonly PlannedTaskShape[],
  options: { readonly contractGlobs?: readonly string[]; readonly frozenPaths?: readonly string[] } = {},
): WaveShapeReport {
  const contract = (options.contractGlobs ?? DEFAULT_CONTRACT_GLOBS).map(stage0GlobToRegExp);
  const frozen = new Set((options.frozenPaths ?? []).map(normalize));
  const findings: WaveShapeFinding[] = [];
  const proposals: FreezeProposal[] = [];
  const waves = [...new Set(tasks.map((task) => task.wave))].sort((left, right) => left - right);
  for (const wave of waves) {
    const members = tasks.filter((task) => task.wave === wave).sort((left, right) => left.id.localeCompare(right.id));
    for (let i = 0; i < members.length; i += 1) {
      for (let j = i + 1; j < members.length; j += 1) {
        const left = members[i];
        const right = members[j];
        if (!left || !right) continue;
        const shared = overlaps(left.writeScope, right.writeScope).filter((item) => !frozen.has(item));
        if (shared.length === 0) continue;
        const fuse = shared.length >= 2;
        findings.push({
          kind: fuse ? "shared_files_fuse" : "shared_file_chain",
          wave,
          taskIds: [left.id, right.id],
          paths: shared,
          suggestion: fuse
            ? `fuse ${left.id} and ${right.id} into one cohesive task; they share ${shared.length} paths`
            : `run ${right.id} after ${left.id} lands (add a dependency), or move ${shared[0] ?? "the shared path"} into a sidecar`,
        });
      }
    }
    if (members.length < 2) continue;
    const contractPaths = new Set<string>();
    const fromTasks = new Set<string>();
    for (const task of members) {
      for (const scope of task.writeScope.map(normalize)) {
        if (frozen.has(scope)) continue;
        if (contract.some((glob) => glob.test(scope.replace(/\/\*\*$|\/$/, "/x")))) {
          contractPaths.add(scope);
          fromTasks.add(task.id);
        }
      }
    }
    if (contractPaths.size === 0) continue;
    const paths = [...contractPaths].sort();
    const ids = [...fromTasks].sort();
    findings.push({
      kind: "unfrozen_contract",
      wave,
      taskIds: ids,
      paths,
      suggestion: `commit ${paths.join(", ")} in a single-writer freeze step before wave ${wave} branches, so its ${members.length} parallel tasks compile against it`,
    });
    proposals.push({ wave, contractPaths: paths, fromTaskIds: ids });
  }
  return { findings, freezeProposals: proposals };
}

/**
 * Slices a dependency graph into micro-waves of at most `limit` tasks. A task enters a wave only
 * after every dependency sits in an earlier wave. Ties keep input order. Throws on a cycle.
 */
export function planMicroWaves(
  tasks: readonly { readonly id: string; readonly dependsOn?: readonly string[] }[],
  limit: number,
): string[][] {
  const max = Math.max(1, limit);
  const known = new Set(tasks.map((task) => task.id));
  const placed = new Map<string, number>();
  const waves: string[][] = [];
  let remaining = [...tasks];
  while (remaining.length > 0) {
    const current: string[] = [];
    const waveIndex = waves.length;
    const next: typeof remaining = [];
    for (const task of remaining) {
      const deps = (task.dependsOn ?? []).filter((dep) => known.has(dep));
      const ready = deps.every((dep) => {
        const at = placed.get(dep);
        return at !== undefined && at < waveIndex;
      });
      if (ready && current.length < max) current.push(task.id);
      else next.push(task);
    }
    if (current.length === 0) {
      throw new Error(`dependency cycle among ${next.map((task) => task.id).join(", ")}`);
    }
    for (const id of current) placed.set(id, waveIndex);
    waves.push(current);
    remaining = next;
  }
  return waves;
}

function normalize(scope: string): string {
  return scope.replaceAll("\\", "/").replace(/^\.\//, "");
}

function covers(scope: string, other: string): boolean {
  if (scope === other) return true;
  const dir = scope.endsWith("/**") ? scope.slice(0, -3) : scope.endsWith("/") ? scope.slice(0, -1) : null;
  if (dir === null) return false;
  const target = other.endsWith("/**") ? other.slice(0, -3) : other.endsWith("/") ? other.slice(0, -1) : other;
  return target === dir || target.startsWith(`${dir}/`);
}

function overlaps(left: readonly string[], right: readonly string[]): string[] {
  const out = new Set<string>();
  for (const a of left.map(normalize)) {
    for (const b of right.map(normalize)) {
      if (covers(a, b)) out.add(b);
      else if (covers(b, a)) out.add(a);
    }
  }
  return [...out].sort();
}
