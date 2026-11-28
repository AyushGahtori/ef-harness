import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { KnowledgeGraphRepo, openKnowledgeGraph, type NodeRecord } from "@ef-harness/db";

import type { ExportEntity, HistoryRecord } from "./types.js";
import { RehydrationError } from "./errors.js";

const EDGE_TYPES = new Set([
  "implements",
  "verifies",
  "consumes_contract",
  "produces_contract",
  "obeys",
  "handles_edge_case",
  "derived_from",
  "depends_on",
  "waives",
  "belongs_to",
  "documents",
  "cites",
  "comments_on",
  "supersedes",
]);

const NODE_KIND: Record<Exclude<ExportEntity["kind"], "edge">, string> = {
  decision: "decision",
  requirement: "spec_item",
  entity: "arch_node",
  contract: "contract",
  feature: "feature",
  screen: "journey",
  rule: "rule",
  task: "task",
};

export interface RehydratedCheck {
  readonly id: string;
  readonly featureId: string;
  readonly requirementId: string;
}

export interface RehydratedDatabase {
  readonly path: string;
  readonly graph: KnowledgeGraphRepo;
  search(query: string): readonly { readonly id: string; readonly title: string; readonly rank: number }[];
  node(id: string): NodeRecord | null;
  writerEpoch(): number;
  taskRollup(featureId: string): number;
  close(): void;
}

export function rebuildStateDatabase(input: {
  readonly projectId: string;
  readonly writerEpoch: number;
  readonly deviceId: string;
  readonly canonicalGraphSha256: string;
  readonly entities: readonly ExportEntity[];
  readonly history: readonly HistoryRecord[];
  readonly checks?: readonly RehydratedCheck[];
}): RehydratedDatabase {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-portability-state-"));
  const filePath = path.join(dir, "state.db");
  const graph = openKnowledgeGraph({ location: filePath });
  try {
    const nodes = [];
    const edges = [];
    for (const entity of input.entities) {
      if (entity.deleted) continue;
      if (entity.kind === "edge") {
        const edge = readEdge(entity);
        if (edge) edges.push(edge);
        continue;
      }
      nodes.push({
        op: "create" as const,
        id: entity.id,
        kind: NODE_KIND[entity.kind],
        title: entity.title ?? entity.id,
        text: entity.text ?? "",
        fields: entity.fields,
      });
    }
    for (const check of input.checks ?? []) {
      nodes.push({
        op: "create" as const,
        id: check.id,
        kind: "check",
        title: check.id,
        text: "",
        fields: { feature: check.featureId, requirementId: check.requirementId },
      });
    }
    if (nodes.length > 0 || edges.length > 0) {
      const createdAt = Date.parse(input.history.at(-1)?.at ?? "1970-01-01T00:00:00.000Z");
      graph.commitChangeSet({
        origin: "import",
        author: "rehydrator",
        summary: `rehydrate ${input.projectId}`,
        createdAt: Number.isNaN(createdAt) ? 0 : createdAt,
        nodes,
        edges,
      });
    }
    for (const entity of input.entities) {
      if (entity.deleted || entity.kind !== "task") continue;
      const feature = typeof entity.fields.feature === "string" ? entity.fields.feature : entity.id;
      graph.connection
        .prepare(
          `INSERT INTO task_runtime(task, feature, state, level, epoch, updated_rev)
           VALUES (:task, :feature, 'READY', 'Mid', 0, :rev)`,
        )
        .run({ task: entity.id, feature, rev: graph.currentRevision() });
    }
    putMeta(graph, "project_id", input.projectId);
    putMeta(graph, "writer_epoch", String(input.writerEpoch));
    putMeta(graph, "device_id", input.deviceId);
    putMeta(graph, "canonical_graph_sha256", input.canonicalGraphSha256);
    putMeta(graph, "stream_epoch", "1");
  } catch (error) {
    graph.close();
    throw new RehydrationError(
      "sqlite_rebuild_failed",
      error instanceof Error ? error.message : "SQLite rebuild failed",
    );
  }
  return databaseFor(filePath, graph);
}

export function openRehydratedDatabase(filePath: string): RehydratedDatabase {
  const graph = openKnowledgeGraph({ location: filePath, initialize: false });
  return databaseFor(filePath, graph);
}

export function parseSealedCheckBundle(plaintext: string): readonly RehydratedCheck[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(plaintext);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const checks: RehydratedCheck[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    if (typeof record.id !== "string" || typeof record.featureId !== "string") continue;
    const requirementId = typeof record.requirementId === "string" ? record.requirementId : "";
    checks.push({ id: record.id, featureId: record.featureId, requirementId });
  }
  return checks;
}

function databaseFor(filePath: string, graph: KnowledgeGraphRepo): RehydratedDatabase {
  return {
    path: filePath,
    graph,
    search(query: string) {
      const rows = graph.connection
        .prepare(
          `SELECT nodes.id AS id, nodes.title AS title, bm25(kb_words) AS rank
             FROM kb_words
             JOIN nodes ON nodes.nid = kb_words.rowid
            WHERE kb_words MATCH :match
            ORDER BY rank`,
        )
        .all({ match: query });
      return rows.map((row) => ({
        id: readText(row.id),
        title: readText(row.title),
        rank: readNumber(row.rank),
      }));
    },
    node(id: string) {
      return graph.getNode(id);
    },
    writerEpoch() {
      return readNumber(readMeta(graph, "writer_epoch"));
    },
    taskRollup(featureId: string) {
      const row = graph.connection
        .prepare(
          `SELECT coalesce(sum(n), 0) AS n FROM rollup_feature_tasks WHERE feature = :feature`,
        )
        .get({ feature: featureId });
      return row ? readNumber(row.n) : 0;
    },
    close() {
      graph.close();
    },
  };
}

function readEdge(entity: ExportEntity): { readonly op: "create"; readonly src: string; readonly type: string; readonly dst: string } | null {
  const src = entity.fields.src;
  const dst = entity.fields.dst;
  const type = entity.fields.type;
  if (typeof src !== "string" || typeof dst !== "string" || typeof type !== "string") return null;
  if (!EDGE_TYPES.has(type)) return null;
  return { op: "create", src, type, dst };
}

function putMeta(graph: KnowledgeGraphRepo, key: string, value: string): void {
  graph.connection
    .prepare(
      `INSERT INTO meta(key, value) VALUES (:key, :value)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    )
    .run({ key, value });
}

function readMeta(graph: KnowledgeGraphRepo, key: string): unknown {
  const row = graph.connection.prepare("SELECT value FROM meta WHERE key = :key").get({ key });
  return row?.value;
}

function readText(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "bigint") return String(value);
  return "";
}

function readNumber(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "string" && value.length > 0) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}
