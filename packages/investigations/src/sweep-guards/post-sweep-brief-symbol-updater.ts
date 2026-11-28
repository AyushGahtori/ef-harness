import type { ProjectStateDb } from "@ef-harness/db";
import {
  KnowledgePacketSlicer,
  type ProjectPrefix,
  type SliceGraph,
} from "@ef-harness/planner";
import { SweepSymbolMapStore } from "./symbol-map-store.js";
import type { QueuedTaskRecord, SweepSymbolMapEntry } from "./types.js";

const MAX_SYMBOL_MAP_HEADER_TOKENS = 300;

function approximateTokenCount(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

function rewriteScopePath(path: string, pathMappings: Readonly<Record<string, string>>): string {
  for (const [oldPath, newPath] of Object.entries(pathMappings)) {
    if (path === oldPath || path.startsWith(`${oldPath}/`)) {
      return path.replace(oldPath, newPath);
    }
  }
  return path;
}

export type PostSweepBriefSymbolUpdaterOptions = {
  readonly state?: ProjectStateDb;
  readonly now?: () => number;
};

const BRIEF_STATES = new Set(["READY", "BLOCKED"]);

export class PostSweepBriefSymbolUpdater {
  private readonly symbolMaps = new Map<string, SweepSymbolMapEntry>();
  private readonly store: SweepSymbolMapStore | null;
  private readonly now: () => number;

  constructor(options: PostSweepBriefSymbolUpdaterOptions = {}) {
    this.now = options.now ?? (() => Date.now());
    this.store = options.state ? new SweepSymbolMapStore(options.state, this.now) : null;
  }

  persistSymbolMap(entry: SweepSymbolMapEntry): void {
    this.symbolMaps.set(entry.sweepId, entry);
    this.store?.persist(entry);
  }

  getSymbolMap(sweepId: string): SweepSymbolMapEntry | undefined {
    return this.symbolMaps.get(sweepId);
  }

  buildCompactHeader(entry: SweepSymbolMapEntry): string {
    const lines = [
      "[RECENT SWEEP SYMBOL MAP]",
      `sweepId: ${entry.sweepId}`,
      "pathMappings:",
      ...Object.entries(entry.pathMappings).map(([k, v]) => `  ${k} → ${v}`),
      "symbolMappings:",
      ...Object.entries(entry.symbolMappings).map(([k, v]) => `  ${k} → ${v}`),
    ];
    if (entry.persistedExclusions.length > 0) {
      lines.push(`persistedExclusions: ${entry.persistedExclusions.join(", ")}`);
    }
    let header = lines.join("\n");
    while (approximateTokenCount(header) > MAX_SYMBOL_MAP_HEADER_TOKENS && lines.length > 3) {
      lines.pop();
      header = `${lines.join("\n")}\n…`;
    }
    return header;
  }

  updateQueuedTasks(
    tasks: readonly QueuedTaskRecord[],
    entry: SweepSymbolMapEntry,
  ): { updated: QueuedTaskRecord[]; count: number } {
    const header = this.buildCompactHeader(entry);
    let count = 0;
    const updated = tasks.map((task) => {
      if (!BRIEF_STATES.has(task.status)) {
        return task;
      }
      const newScope = task.writeScope.map((p) => rewriteScopePath(p, entry.pathMappings));
      const scopeChanged = newScope.some((p, i) => p !== task.writeScope[i]);
      const briefNeedsHeader = !task.compiledBrief.includes("[RECENT SWEEP SYMBOL MAP]");
      if (!scopeChanged && !briefNeedsHeader) {
        return task;
      }
      count += 1;
      const brief = briefNeedsHeader ? `${header}\n\n${task.compiledBrief}` : task.compiledBrief;
      return { ...task, writeScope: newScope, compiledBrief: brief };
    });
    return { updated, count };
  }

  applyToReadyAndBlocked(entry: SweepSymbolMapEntry): { readonly updated: number } {
    this.persistSymbolMap(entry);
    if (!this.store) return { updated: 0 };
    return this.store.applyReadyAndBlocked(entry, this.buildCompactHeader(entry));
  }
}

export function compileBriefWithSweepMap(input: {
  readonly slicer: KnowledgePacketSlicer;
  readonly graph: SliceGraph;
  readonly project: ProjectPrefix;
  readonly header: string;
}): string {
  const compiled = input.slicer.compileTaskBrief({
    graph: input.graph,
    project: input.project,
    recentSweepSymbolMap: input.header,
  });
  if ("text" in compiled) return compiled.text;
  return input.header;
}

export { MAX_SYMBOL_MAP_HEADER_TOKENS };