import type { CanonicalGraphNode } from "./graph/types.js";
import { plainNodeTitle } from "./categories.js";

export interface ParsedMermaidNode {
  readonly id: string;
  readonly label: string;
  readonly matchedNode: CanonicalGraphNode | null;
  readonly x: number;
  readonly y: number;
}

export interface ParsedMermaidEdge {
  readonly id: string;
  readonly source: string;
  readonly target: string;
  readonly label: string;
}

export interface ParsedMermaidFlowchart {
  readonly parsed: boolean;
  readonly direction: "LR" | "TD";
  readonly nodes: readonly ParsedMermaidNode[];
  readonly edges: readonly ParsedMermaidEdge[];
}

function cleanLabel(raw: string): string {
  return raw
    .trim()
    .replace(/^["'`]|["'`]$/g, "")
    .replace(/#quot;/gi, '"')
    .replace(/#lt;/gi, "<")
    .replace(/#gt;/gi, ">")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function parseNodeToken(token: string): { id: string; label?: string } | null {
  const trimmed = token.trim();
  if (!trimmed) return null;
  // Match shapes: id["Label"], id[Label], id(Label), id((Label)), id{{Label}}, id{Label}, id([Label]), id[(Label)], id>Label]
  const shaped =
    /^([A-Za-z0-9_.:-]+)\s*(?:\(\[(.+?)\]\)|\[\((.+?)\)\]|\(\((.+?)\)\)|\{\{(.+?)\}\}|\[(.+?)\]|\((.+?)\)|\{(.+?)\}|>(.+?)\])/.exec(
      trimmed,
    );
  if (shaped) {
    const id = shaped[1]!;
    const rawLabel =
      shaped[2] ??
      shaped[3] ??
      shaped[4] ??
      shaped[5] ??
      shaped[6] ??
      shaped[7] ??
      shaped[8] ??
      shaped[9] ??
      id;
    return { id, label: cleanLabel(rawLabel) };
  }
  const bare = /^([A-Za-z0-9_.:-]+)$/.exec(trimmed);
  if (bare) return { id: bare[1]! };
  return null;
}

function normalizeMatchKey(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function matchDesignNode(
  id: string,
  label: string,
  designNodes: readonly CanonicalGraphNode[],
): CanonicalGraphNode | null {
  const idNorm = normalizeMatchKey(id);
  const labelNorm = normalizeMatchKey(label);
  for (const node of designNodes) {
    if (node.id === id) return node;
    const nodeIdNorm = normalizeMatchKey(node.id);
    if (nodeIdNorm === idNorm || nodeIdNorm === labelNorm) return node;
    const titleNorm = normalizeMatchKey(plainNodeTitle(node));
    if (titleNorm.length > 2 && (titleNorm === labelNorm || titleNorm === idNorm)) return node;
  }
  // Substring fallback only for distinctive names (>= 5 chars)
  for (const node of designNodes) {
    const titleNorm = normalizeMatchKey(plainNodeTitle(node));
    if (labelNorm.length >= 5 && titleNorm.length >= 5 && (titleNorm.includes(labelNorm) || labelNorm.includes(titleNorm))) {
      return node;
    }
  }
  return null;
}

const EDGE_PATTERN =
  /(.+?)\s*(?:-->\|([^|]+)\||--\s+([^->]+?)\s+-->|-\.\s*([^.]+?)\s*\.->|==\s*([^=]+?)\s*==>|-->|-.->|==>|---)\s*(.+)/;

export function parseMermaidFlowchart(
  source: string,
  designNodes: readonly CanonicalGraphNode[],
): ParsedMermaidFlowchart {
  // Strip optional YAML frontmatter (`---\ntitle: ...\n---`) used by production .mmd files.
  const withoutFrontmatter = source.replace(/^\s*---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
  const lines = withoutFrontmatter
    .split(/\r?\n/)
    .map((line) => line.replace(/%%.*$/, "").trim())
    .filter((line) => line.length > 0);

  if (lines.length === 0) {
    return { parsed: false, direction: "LR", nodes: [], edges: [] };
  }

  let direction: "LR" | "TD" = "LR";
  const header = lines[0]!;
  if (/^(?:flowchart|graph)\s+(TB|TD|BT)/i.test(header)) {
    direction = "TD";
  } else if (/^(?:flowchart|graph)\s+(LR|RL)/i.test(header)) {
    direction = "LR";
  } else if (!/^(?:flowchart|graph)\b/i.test(header)) {
    // Non-flowchart diagram (sequence, erDiagram, etc.) -> fall back to MermaidView
    return { parsed: false, direction: "LR", nodes: [], edges: [] };
  }

  const labels = new Map<string, string>();
  const order: string[] = [];
  const edges: ParsedMermaidEdge[] = [];
  const seenEdges = new Set<string>();

  const register = (id: string, label?: string): void => {
    if (!labels.has(id)) {
      labels.set(id, label ?? id);
      order.push(id);
    } else if (label && labels.get(id) === id) {
      labels.set(id, label);
    }
  };

  for (const rawLine of lines.slice(1)) {
    if (/^(?:subgraph|end|style|classDef|class|linkStyle|click|direction)\b/i.test(rawLine)) continue;
    const statements = rawLine.split(";").map((s) => s.trim()).filter(Boolean);
    for (const stmt of statements) {
      const match = EDGE_PATTERN.exec(stmt);
      if (match) {
        const leftRaw = match[1]!;
        const edgeLabel = cleanLabel(match[2] ?? match[3] ?? match[4] ?? match[5] ?? "");
        const rightRaw = match[6]!;
        const leftTokens = leftRaw.split("&").map((t) => parseNodeToken(t)).filter((t): t is { id: string; label?: string } => t !== null);
        // Handle simple chained edge on the right side by taking the first segment if another arrow follows
        const rightHead = rightRaw.split(/\s*(?:-->|-.->|==>|---)\s*/)[0] ?? rightRaw;
        const rightTokens = rightHead.split("&").map((t) => parseNodeToken(t)).filter((t): t is { id: string; label?: string } => t !== null);
        for (const l of leftTokens) {
          register(l.id, l.label);
          for (const r of rightTokens) {
            register(r.id, r.label);
            const key = `${l.id}->${r.id}:${edgeLabel}`;
            if (!seenEdges.has(key)) {
              seenEdges.add(key);
              edges.push({
                id: `m-edge-${String(edges.length)}-${l.id}-${r.id}`,
                source: l.id,
                target: r.id,
                label: edgeLabel,
              });
            }
          }
        }
        continue;
      }
      const solo = parseNodeToken(stmt);
      if (solo) register(solo.id, solo.label);
    }
  }

  if (order.length === 0 || (order.length === 1 && edges.length === 0)) {
    return { parsed: false, direction, nodes: [], edges: [] };
  }

  // Assign topological layers for clean non-overlapping coordinates
  const inDegree = new Map<string, number>();
  const outgoing = new Map<string, string[]>();
  for (const id of order) {
    inDegree.set(id, 0);
    outgoing.set(id, []);
  }
  for (const edge of edges) {
    inDegree.set(edge.target, (inDegree.get(edge.target) ?? 0) + 1);
    outgoing.get(edge.source)?.push(edge.target);
  }

  const layer = new Map<string, number>();
  const queue: string[] = order.filter((id) => (inDegree.get(id) ?? 0) === 0);
  if (queue.length === 0 && order[0]) queue.push(order[0]);
  for (const id of queue) layer.set(id, 0);

  let cursor = 0;
  while (cursor < queue.length) {
    const current = queue[cursor++]!;
    const currentLayer = layer.get(current) ?? 0;
    for (const next of outgoing.get(current) ?? []) {
      const candidate = currentLayer + 1;
      if ((layer.get(next) ?? -1) < candidate && candidate < order.length) {
        layer.set(next, candidate);
        queue.push(next);
      }
    }
  }
  for (const id of order) {
    if (!layer.has(id)) layer.set(id, 0);
  }

  const byLayer = new Map<number, string[]>();
  for (const id of order) {
    const l = layer.get(id) ?? 0;
    const list = byLayer.get(l) ?? [];
    list.push(id);
    byLayer.set(l, list);
  }

  const parsedNodes: ParsedMermaidNode[] = [];
  for (const [layerIdx, ids] of [...byLayer.entries()].sort((a, b) => a[0] - b[0])) {
    ids.forEach((id, rowIdx) => {
      const label = labels.get(id) ?? id;
      const matchedNode = matchDesignNode(id, label, designNodes);
      const x = direction === "LR" ? 60 + layerIdx * 320 : 60 + rowIdx * 290;
      const y = direction === "LR" ? 60 + rowIdx * 145 : 60 + layerIdx * 170;
      parsedNodes.push({ id, label, matchedNode, x, y });
    });
  }

  return { parsed: true, direction, nodes: parsedNodes, edges };
}
