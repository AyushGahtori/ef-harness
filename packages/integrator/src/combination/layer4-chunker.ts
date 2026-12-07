import type {
  AstSeamScanSummary,
  DomainChunk,
  InventoryUnit,
  SeamFinding,
} from "./types.js";

const PASS_DEFINITIONS: readonly {
  readonly passIndex: 1 | 2 | 3 | 4 | 5 | 6;
  readonly passLabel: string;
  readonly pathHints: readonly string[];
}[] = [
  { passIndex: 1, passLabel: "Tooling, Config, Schema & Shared Contracts", pathHints: ["schema/", "packages/shared-contracts", "packages/shared-observability", "tsconfig", "package.json"] },
  { passIndex: 2, passLabel: "DB, IPC & Transport", pathHints: ["packages/db", "packages/ipc", "packages/sim", "packages/git-engine"] },
  { passIndex: 3, passLabel: "Execution, Sandbox & Verifier", pathHints: ["packages/sandbox", "packages/worker-loop", "packages/completeness-gate", "packages/verifier", "packages/test-env", "packages/mcp-server"] },
  { passIndex: 4, passLabel: "Core Domain Engines", pathHints: ["packages/discovery", "packages/spec-expansion", "packages/research-engine", "packages/intake", "packages/brownfield", "packages/dictation"] },
  { passIndex: 5, passLabel: "Orchestrators & Adapters", pathHints: ["packages/planner", "packages/integrator", "packages/steering", "packages/governor", "packages/providers", "packages/runtime-adapters", "packages/portability", "packages/ship-deploy", "packages/investigations"] },
  { passIndex: 6, passLabel: "UI, Desktop, Daemon & Release Gates", pathHints: ["apps/daemon", "apps/desktop", "apps/renderer", "packages/meta-lab", "tests/e2e", "benchmarks/"] },
];

function classifyUnitPass(unit: InventoryUnit): { passIndex: 1 | 2 | 3 | 4 | 5 | 6; passLabel: string } {
  for (const def of PASS_DEFINITIONS) {
    if (unit.changedFiles.some((f) => def.pathHints.some((h) => f.includes(h)))) {
      return { passIndex: def.passIndex, passLabel: def.passLabel };
    }
  }
  return { passIndex: 4, passLabel: "Core Domain Engines" };
}

function fileSignalScore(relPath: string): number {
  const norm = relPath.replace(/\\/g, "/").toLowerCase();
  if (norm.endsWith("package.json") || norm.endsWith("tsconfig.json")) return 100;
  if (norm.endsWith("/src/index.ts") || norm === "src/index.ts") return 95;
  if (norm.includes("ports.") || norm.includes("types.") || norm.includes("contracts.") || norm.includes("schema")) return 90;
  if (norm.includes("ddl") || norm.includes("store.") || norm.includes("controller") || norm.includes("orchestrator")) return 80;
  if (norm.includes("/tests/") || /\.test\.|\.spec\./.test(norm)) return 10;
  return 50;
}

export interface ChunkPartitionOptions {
  readonly minChunkSize?: number;
  readonly maxChunkSize?: number;
  readonly maxHighSignalFiles?: number;
}

export class DomainChunkPartitioner {
  private readonly minChunkSize: number;
  private readonly maxChunkSize: number;
  private readonly maxHighSignalFiles: number;

  constructor(options: ChunkPartitionOptions = {}) {
    this.minChunkSize = options.minChunkSize ?? 4;
    this.maxChunkSize = options.maxChunkSize ?? 6;
    this.maxHighSignalFiles = options.maxHighSignalFiles ?? 15;
  }

  partition(input: {
    readonly units: readonly InventoryUnit[];
    readonly astSummary?: AstSeamScanSummary;
    readonly findings?: readonly SeamFinding[];
    readonly auditProgressCheatSheet?: string;
  }): readonly DomainChunk[] {
    const activeUnits = input.units.filter((u) => u.classification !== "superseded_empty");
    if (activeUnits.length === 0) return [];

    const byPass = new Map<1 | 2 | 3 | 4 | 5 | 6, { passLabel: string; units: InventoryUnit[] }>();
    for (const unit of activeUnits) {
      const { passIndex, passLabel } = classifyUnitPass(unit);
      const bucket = byPass.get(passIndex) ?? { passLabel, units: [] };
      bucket.units.push(unit);
      byPass.set(passIndex, bucket);
    }

    const collisionPartners = new Map<string, Set<string>>();
    if (input.astSummary) {
      for (const [, owners] of input.astSummary.sharedFileCollisions) {
        for (const a of owners) {
          const set = collisionPartners.get(a) ?? new Set<string>();
          for (const b of owners) {
            if (a !== b) set.add(b);
          }
          collisionPartners.set(a, set);
        }
      }
    }

    const chunks: DomainChunk[] = [];
    let chunkSeq = 1;
    const cheatSheet =
      input.auditProgressCheatSheet ??
      `# Audit Progress Cheat-Sheet\nActive units: ${activeUnits.length}\nPasses: 1..6 (bottom-up)`;

    const sortedPasses = [...byPass.entries()].sort(([a], [b]) => a - b);
    for (const [passIndex, bucket] of sortedPasses) {
      const ordered = this.orderByAffinity(bucket.units, collisionPartners);
      let cursor = 0;
      while (cursor < ordered.length) {
        const remaining = ordered.length - cursor;
        const take =
          remaining <= this.maxChunkSize
            ? remaining
            : remaining - this.maxChunkSize < this.minChunkSize && remaining >= this.minChunkSize
              ? Math.ceil(remaining / 2)
              : this.maxChunkSize;

        const slice = ordered.slice(cursor, cursor + take);
        cursor += take;

        const unitIdSet = new Set(slice.map((u) => u.id));
        const allFiles = new Set<string>();
        for (const u of slice) {
          for (const f of u.changedFiles) allFiles.add(f);
          for (const f of u.dirtyFiles) allFiles.add(f);
        }

        const highSignalFiles = [...allFiles]
          .sort((a, b) => fileSignalScore(b) - fileSignalScore(a) || a.localeCompare(b))
          .slice(0, this.maxHighSignalFiles);

        const relatedFindingIds = (input.findings ?? [])
          .filter((f) => f.unitIds.some((uid) => unitIdSet.has(uid)))
          .map((f) => f.id);

        chunks.push({
          chunkId: `chunk-${String(chunkSeq).padStart(3, "0")}`,
          passIndex,
          passLabel: bucket.passLabel,
          unitIds: slice.map((u) => u.id),
          highSignalFiles,
          relatedFindingIds,
          auditProgressCheatSheet: cheatSheet,
        });
        chunkSeq += 1;
      }
    }

    return chunks;
  }

  private orderByAffinity(
    units: readonly InventoryUnit[],
    collisionPartners: ReadonlyMap<string, ReadonlySet<string>>,
  ): InventoryUnit[] {
    const remaining = [...units].sort((a, b) => a.taskNumber.localeCompare(b.taskNumber));
    const ordered: InventoryUnit[] = [];
    const visited = new Set<string>();

    while (remaining.length > 0) {
      const seed = remaining.shift();
      if (!seed || visited.has(seed.id)) continue;
      visited.add(seed.id);
      ordered.push(seed);

      const partners = collisionPartners.get(seed.id);
      if (partners && partners.size > 0) {
        for (let i = 0; i < remaining.length; i += 1) {
          const cand = remaining[i];
          if (cand && partners.has(cand.id) && !visited.has(cand.id)) {
            visited.add(cand.id);
            ordered.push(cand);
            remaining.splice(i, 1);
            i -= 1;
          }
        }
      }
    }
    return ordered;
  }
}
