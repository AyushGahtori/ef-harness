import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { bindKnowledgeGraph, openProjectStateDb } from "@ef-harness/db";
import { parseDataEnvelope, responseText } from "../../../mcp-server/src/index.js";
import type { AttemptMcpServer, CallToolResult } from "../../../mcp-server/src/index.js";
import { createWorld } from "../../../mcp-server/tests/support.js";
import {
  InMemorySearchReadStore,
  InMemoryTelemetryStore,
  KbPullToolHandlers,
  PullReadAnalyticsRecorder,
  projectStateFtsRepo,
} from "../../src/rule-matching/index.js";
import {
  BROWNFIELD_CONVENTION_TOKEN_CAP,
  KnowledgePacketSlicer,
  LEVEL_BUDGETS,
  SWEEP_SYMBOL_MAP_TOKEN_CAP,
  SqliteSliceGraph,
  countTokens,
  createSliceDatabase,
  insertEdge,
  insertNode,
  insertRuntime,
  insertScope,
  words,
  type ProjectPrefix,
} from "../../src/slicer/index.js";

const PROJECT: ProjectPrefix = {
  projectId: "cafe",
  stackOverview: "typescript node sqlite",
  universalRules: ["integer money", "utc storage"],
};

const closers: Array<() => void> = [];
const dirs: string[] = [];

afterEach(() => {
  for (const close of closers.splice(0)) close();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe("canonical brief and kb pull tools", () => {
  it("keeps Junior and Senior briefs inside their caps and refuses an oversized MUST band", () => {
    const db = createSliceDatabase();
    insertNode(db, {
      id: "T-Level",
      kind: "task",
      title: "T-Level",
      text: "Compile a sized brief",
      fields: { tags: ["api", "data"] },
    });
    insertRuntime(db, { task: "T-Level", feature: "F-Level", level: "Junior" });
    insertScope(db, "T-Level", "src/level/**", "write");
    for (let index = 0; index < 14; index += 1) {
      const id = `F-${index}`;
      insertNode(db, {
        id,
        kind: "research_fact",
        title: id,
        text: words(400, `fact${index}x`),
        fields: { verified: true, relevance: 100 - index },
      });
      insertEdge(db, { src: "T-Level", type: "depends_on", dst: id });
    }
    const graph = new SqliteSliceGraph(db).neighborhood("T-Level");
    const slicer = new KnowledgePacketSlicer();
    const junior = slicer.compileTaskBrief({ graph, project: PROJECT, tier: "Junior" });
    const senior = slicer.compileTaskBrief({ graph, project: PROJECT, tier: "Senior" });
    expect("code" in junior).toBe(false);
    expect("code" in senior).toBe(false);
    if ("code" in junior || "code" in senior) return;
    expect(junior.tier).toBe("Junior");
    expect(senior.tier).toBe("Senior");
    expect(junior.bands.MUST.every((item) => item.band === "MUST")).toBe(true);
    expect(junior.bands.SHOULD.every((item) => item.band === "SHOULD")).toBe(true);
    expect(junior.bands.COULD.every((item) => item.band === "COULD")).toBe(true);
    expect(junior.bands.COULD.map((item) => item.pointer)).toEqual(
      expect.arrayContaining(["kb.search", "kb.get_node", "kb.list_rules", "kb.get_contract"]),
    );
    expect(junior.brief.manifest.tokenBreakdown.total).toBeGreaterThanOrEqual(LEVEL_BUDGETS.junior.targetMin);
    expect(junior.brief.manifest.tokenBreakdown.total).toBeLessThanOrEqual(LEVEL_BUDGETS.junior.targetMax);
    expect(senior.brief.manifest.tokenBreakdown.total).toBeGreaterThanOrEqual(LEVEL_BUDGETS.senior.targetMin);
    expect(senior.brief.manifest.tokenBreakdown.total).toBeLessThanOrEqual(LEVEL_BUDGETS.senior.targetMax);

    const heavy = createSliceDatabase();
    insertNode(heavy, { id: "T-Mid", kind: "task", title: "T-Mid", text: words(3398, "mid"), fields: {} });
    insertRuntime(heavy, { task: "T-Mid", feature: "F-Mid", level: "junior" });
    insertScope(heavy, "T-Mid", "src/mid/**", "write");
    const heavyGraph = new SqliteSliceGraph(heavy).neighborhood("T-Mid");
    const refused = slicer.compileTaskBrief({ graph: heavyGraph, project: PROJECT, tier: "Junior" });
    expect(refused).toMatchObject({
      code: "MustBandOversizeRefusal",
      tier: "Junior",
      mustTokens: 3400,
      ceiling: LEVEL_BUDGETS.junior.mustRefusal,
    });
    const seniorHeavy = slicer.compileTaskBrief({ graph: heavyGraph, project: PROJECT, tier: "Senior" });
    expect("code" in seniorHeavy).toBe(false);
  });

  it("caps brownfield and sweep headers and promotes a could fact without cutting MUST", () => {
    const db = createSliceDatabase();
    insertNode(db, { id: "T-Head", kind: "task", title: "T-Head", text: "Keep the must line", fields: { tags: ["api"] } });
    insertRuntime(db, { task: "T-Head", feature: "F-Head", level: "Mid" });
    insertScope(db, "T-Head", "src/head/**", "write");
    insertNode(db, { id: "REQ-1", kind: "spec_item", title: "Visible requirement", text: "MUSTBODY stays whole" });
    insertEdge(db, { src: "T-Head", type: "implements", dst: "REQ-1" });
    insertNode(db, { id: "F-Side", kind: "feature", title: "Side feature", text: "SIDEBODY stays available" });
    insertEdge(db, { src: "T-Head", type: "depends_on", dst: "F-Side" });
    const graph = new SqliteSliceGraph(db).neighborhood("T-Head");
    const slicer = new KnowledgePacketSlicer();
    const conventions = words(BROWNFIELD_CONVENTION_TOKEN_CAP + 100, "convention");
    const sweep = words(SWEEP_SYMBOL_MAP_TOKEN_CAP + 100, "symbol");
    const brief = slicer.compileTaskBrief({
      graph,
      project: PROJECT,
      tier: "Mid",
      brownfieldConventions: conventions,
      recentSweepSymbolMap: sweep,
    });
    expect("code" in brief).toBe(false);
    if ("code" in brief) return;
    expect(brief.tier).toBe("Mid");
    expect(brief.text).toContain("MUSTBODY stays whole");
    expect(brief.text).toContain("brownfield conventions:");
    expect(brief.text).toContain("[RECENT SWEEP SYMBOL MAP]");
    expect(brief.text).not.toContain(`convention${BROWNFIELD_CONVENTION_TOKEN_CAP}`);
    expect(brief.text).not.toContain(`symbol${SWEEP_SYMBOL_MAP_TOKEN_CAP}`);
    const conventionBody = sectionBody(brief.text, "brownfield conventions:", "[RECENT SWEEP SYMBOL MAP]");
    const sweepBody = sectionBody(brief.text, "[RECENT SWEEP SYMBOL MAP]", "## START");
    expect(countTokens(conventionBody)).toBeLessThanOrEqual(BROWNFIELD_CONVENTION_TOKEN_CAP);
    expect(countTokens(sweepBody)).toBeLessThanOrEqual(SWEEP_SYMBOL_MAP_TOKEN_CAP);
    expect(countTokens(conventionBody)).toBe(BROWNFIELD_CONVENTION_TOKEN_CAP);
    expect(countTokens(sweepBody)).toBe(SWEEP_SYMBOL_MAP_TOKEN_CAP);

    const before = slicer.compile(graph, { project: PROJECT, level: "junior" });
    expect(before.could.map((item) => item.id)).toContain("F-Side");
    slicer.upsertBand({
      projectId: PROJECT.projectId,
      tag: "api",
      nodeId: "F-Side",
      band: "SHOULD",
      effectiveWave: 0,
      tokenCost: 4,
      capped: false,
    });
    const promoted = slicer.compile(graph, { project: PROJECT, level: "junior" });
    expect(promoted.should.map((item) => item.id)).toContain("F-Side");
    expect(promoted.could.map((item) => item.id)).not.toContain("F-Side");
    expect(promoted.must.map((item) => item.text).join("\n")).toContain("MUSTBODY stays whole");
  });
});

function sectionBody(text: string, start: string, end: string): string {
  const from = text.indexOf(start);
  const to = text.indexOf(end);
  if (from < 0 || to < 0 || to <= from) return "";
  return text.slice(from + start.length, to).trim();
}
