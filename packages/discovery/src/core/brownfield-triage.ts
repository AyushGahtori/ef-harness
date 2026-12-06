import type { KnowledgeGraphRepo, StoredNode } from "./knowledge-graph-port.js";

export const TRIAGE_DISPOSITIONS = [
  "keep_verified",
  "keep_with_defects",
  "partial_complete",
  "replace_rebuild",
  "net_new",
] as const;

export type TriageDisposition = (typeof TRIAGE_DISPOSITIONS)[number];

export interface TriageFormEntry {
  readonly areaId: string;
  readonly areaName: string;
  readonly disposition: TriageDisposition;
  readonly reason?: string;
  readonly workItemId?: string;
  readonly requirementIds?: readonly string[];
}

export interface RecordedTriageDecision {
  readonly nodeId: string;
  readonly areaId: string;
  readonly disposition: TriageDisposition;
  readonly changeSetId: string;
}

export function isTriageDisposition(value: string | null | undefined): value is TriageDisposition {
  return typeof value === "string" && (TRIAGE_DISPOSITIONS as readonly string[]).includes(value);
}

export function triageDecisionNodeId(areaId: string, workItemId = "project"): string {
  const safeArea = areaId.replace(/[^a-zA-Z0-9._:-]+/g, "-");
  return `decision:triage:${workItemId}:${safeArea}`;
}

/**
 * Stores each 5-way triage choice as an explicit `decision` node in the knowledge graph.
 */
export function recordTriageDecisions(
  repo: KnowledgeGraphRepo,
  entries: readonly TriageFormEntry[],
  options: {
    readonly workItemId?: string;
    readonly author?: string;
    readonly now?: () => number;
  } = {},
): readonly RecordedTriageDecision[] {
  if (entries.length === 0) return [];
  const now = options.now ?? (() => Date.now());
  const timestamp = now();
  const workItemId = options.workItemId ?? "project";
  const author = options.author ?? "developer";
  const changeSetId = `cs-triage-${String(timestamp)}`;

  return repo.transaction(() => {
    const rev = repo.insertChangeSet({
      id: changeSetId,
      origin: "chat",
      author,
      summary: `Record ${String(entries.length)} brownfield triage decision(s)`,
      createdAt: timestamp,
    });

    const recorded: RecordedTriageDecision[] = [];
    for (const entry of entries) {
      if (!isTriageDisposition(entry.disposition)) {
        throw new Error(`Invalid triage disposition: ${String(entry.disposition)}`);
      }
      const itemId = entry.workItemId ?? workItemId;
      const nodeId = triageDecisionNodeId(entry.areaId, itemId);
      const existing: StoredNode | null = repo.getNode(nodeId);
      const fields = {
        status: "settled",
        basis: "explicit",
        work_item: itemId,
        criterion: `triage:${entry.areaId}`,
        value: entry.disposition,
        triageDisposition: entry.disposition,
        appAreaId: entry.areaId,
        appAreaName: entry.areaName,
        ...(entry.reason ? { reason: entry.reason } : {}),
        ...(entry.requirementIds ? { requirementIds: [...entry.requirementIds] } : {}),
      };
      const title = `Triage ${entry.areaName}: ${entry.disposition}`;
      const text = entry.reason
        ? `${entry.areaName} -> ${entry.disposition} (${entry.reason})`
        : `${entry.areaName} -> ${entry.disposition}`;

      if (!existing) {
        repo.insertNode({
          id: nodeId,
          kind: "decision",
          title,
          text,
          fields,
          changeSetId,
          rev,
        });
      } else {
        repo.updateNode({
          id: nodeId,
          title,
          text,
          fields,
          changeSetId,
          rev,
          expectedVersion: existing.version,
        });
      }
      recorded.push({
        nodeId,
        areaId: entry.areaId,
        disposition: entry.disposition,
        changeSetId,
      });
    }
    return recorded;
  });
}
