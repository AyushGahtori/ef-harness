import fs from "node:fs";
import { l1Codemap, xray } from "@ef-harness/brownfield";
import { bindKnowledgeGraph, type ProjectStateDb } from "@ef-harness/db";
import { readBaselineDebt } from "./baseline-debt.js";
import type { BaselineTestHealthSummary } from "./baseline-test-health.js";

export const BROWNFIELD_XRAY_META_KEY = "brownfield.xray" as const;

export interface PersistXrayInput {
  readonly stateDb: ProjectStateDb;
  readonly codeIndexPath: string;
  readonly indexKey: string;
  readonly testHealth?: BaselineTestHealthSummary | null;
  readonly now?: () => number;
}

function parseJsonRecord(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function isDisposition(value: unknown): value is xray.AppAreaDisposition {
  return typeof value === "string" && (xray.APP_AREA_DISPOSITIONS as readonly string[]).includes(value);
}

export function readBrownfieldXray(stateDb: ProjectStateDb): xray.BrownfieldXraySnapshot | null {
  const raw = stateDb.getMeta(BROWNFIELD_XRAY_META_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<xray.BrownfieldXraySnapshot>;
    if (parsed.schema !== "brownfield-xray@1" || !Array.isArray(parsed.areas)) return null;
    return parsed as xray.BrownfieldXraySnapshot;
  } catch {
    return null;
  }
}

export function buildAndPersistXray(input: PersistXrayInput): xray.BrownfieldXraySnapshot {
  const { stateDb, codeIndexPath, indexKey } = input;
  const files: xray.XrayFileInput[] = [];

  if (fs.existsSync(codeIndexPath)) {
    const codeMap = new l1Codemap.CodeIndexCodeMap(codeIndexPath);
    for (const filePath of codeMap.listFiles(indexKey)) {
      const symbols = codeMap.symbolsForPath(indexKey, filePath);
      const pageRank = codeMap.fileRank(indexKey, filePath) ?? 0;
      files.push({
        path: filePath,
        symbolCount: symbols.length,
        pageRank,
      });
    }
  }

  const debt = readBaselineDebt(stateDb);
  const componentRows = stateDb.writer.all(
    "SELECT id, title, fields FROM nodes WHERE kind = 'component' AND status = 'active'",
  ) as Array<{ id: string; title: string; fields: string | null }>;
  const components: xray.XrayComponentNodeInput[] = componentRows.map((row) => {
    const fields = parseJsonRecord(row.fields);
    const compPath = typeof fields.path === "string" ? fields.path : undefined;
    return {
      id: row.id,
      title: row.title,
      ...(compPath ? { path: compPath } : {}),
    };
  });

  const existingAreaRows = stateDb.writer.all(
    "SELECT id, fields FROM nodes WHERE kind = 'arch_node' AND status = 'active'",
  ) as Array<{ id: string; fields: string | null }>;
  const existingDispositions = new Map<string, xray.AppAreaDisposition>();
  for (const row of existingAreaRows) {
    const fields = parseJsonRecord(row.fields);
    if (fields.arch_role === "app_area" && isDisposition(fields.disposition)) {
      existingDispositions.set(row.id, fields.disposition);
    }
  }

  const testHealthInput: xray.XrayTestHealthInput | null = input.testHealth
    ? {
        status:
          input.testHealth.buildBlocked || input.testHealth.knownFailingCount > 0
            ? "broken"
            : input.testHealth.passingCount > 0
              ? "green"
              : "unmeasured",
        summary: input.testHealth.quarantineSummary,
      }
    : null;

  const snapshot = xray.clusterAppAreas({
    commitSha: indexKey,
    files,
    debt,
    components,
    testHealth: testHealthInput,
    existingDispositions,
    generatedAtMs: input.now ? input.now() : Date.now(),
  });

  const kg = bindKnowledgeGraph(stateDb);
  const activeEdges = stateDb.writer.all(
    "SELECT src, dst FROM edges WHERE type = 'documents' AND valid_to_rev IS NULL",
  ) as Array<{ src: string; dst: string }>;
  const existingEdgeKeys = new Set(activeEdges.map((e) => `${e.src}\0${e.dst}`));

  type ChangeSetInput = Parameters<typeof kg.commitChangeSet>[0];
  const nodes: NonNullable<ChangeSetInput["nodes"]>[number][] = [];
  const edges: NonNullable<ChangeSetInput["edges"]>[number][] = [];

  for (const area of snapshot.areas) {
    const existing = kg.getNode(area.id);
    const fields = {
      basis: "observed",
      brownfieldLayer: "today",
      arch_role: "app_area",
      health: area.health,
      anomalies: area.anomalies,
      disposition: area.disposition,
      suggestedDisposition: area.suggestedDisposition,
      paths: area.paths,
      fileCount: area.fileCount,
      symbolCount: area.symbolCount,
      keyFiles: area.keyFiles,
    };
    const text = `${area.name}: ${String(area.fileCount)} files, ${String(area.symbolCount)} symbols, health=${area.health}, anomalies=${String(area.anomalies.length)}`;
    if (!existing) {
      nodes.push({
        op: "create",
        id: area.id,
        kind: "arch_node",
        title: area.name,
        text,
        status: "active",
        fields,
      });
    } else {
      nodes.push({
        op: "update",
        id: area.id,
        class: "clarifying",
        title: area.name,
        text,
        fields,
      });
    }
    for (const componentId of area.componentNodeIds) {
      const edgeKey = `${area.id}\0${componentId}`;
      if (!existingEdgeKeys.has(edgeKey)) {
        existingEdgeKeys.add(edgeKey);
        edges.push({
          op: "create",
          src: area.id,
          type: "documents",
          dst: componentId,
        });
      }
    }
  }

  if (nodes.length > 0 || edges.length > 0) {
    kg.commitChangeSet({
      origin: "research",
      author: "brownfield-xray",
      summary: `xray cluster ${String(snapshot.areas.length)} app area(s)`,
      ...(nodes.length > 0 ? { nodes } : {}),
      ...(edges.length > 0 ? { edges } : {}),
    });
  }

  stateDb.setMeta(BROWNFIELD_XRAY_META_KEY, JSON.stringify(snapshot));
  return snapshot;
}
