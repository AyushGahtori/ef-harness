import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { bindKnowledgeGraph, openProjectStateDb } from "@ef-harness/db";
import { ModelSessions } from "../../src/models/model-session.js";
import { layoutToTurn } from "../../src/models/prompt-layout.js";
import { ArchitectureStage } from "../../src/pipeline/architecture-stage.js";

const dirs: string[] = [];
const closers: Array<() => void> = [];
afterEach(() => {
  for (const close of closers.splice(0)) close();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

const USAGE = { inputTokens: 10, outputTokens: 1, cacheCreationInputTokens: 0, cacheReadInputTokens: 0, reasoningTokens: 0, totalTokens: 11, costMicroUsd: 0 };

function setup() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-narrative-stage-"));
  dirs.push(rootDir);
  const stateDb = openProjectStateDb({ projectId: "proj", rootDir });
  closers.push(() => {
    if (!stateDb.isClosed()) stateDb.close();
  });
  bindKnowledgeGraph(stateDb).commitChangeSet({
    origin: "planner",
    author: "test",
    summary: "seed",
    nodes: [
      { op: "create", id: "D-purpose", kind: "decision", title: "product.purpose", text: "A swipe app for horse buyers.", status: "active", fields: {} },
      { op: "create", id: "FLOW-signup", kind: "arch_node", title: "Sign up", text: "", status: "active", fields: { arch_role: "flow", steps: [{ actor: "visitor", action: "submits the form" }] } },
      { op: "create", id: "FLOW-browse", kind: "arch_node", title: "Browse deck", text: "", status: "active", fields: { arch_role: "flow", steps: [{ actor: "buyer", action: "opens the deck" }] } },
    ],
    edges: [],
  });
  const calls: Array<{ role: string; kind: string | undefined; messages: string[] }> = [];
  const gateway = {
    sessions: (store: ConstructorParameters<typeof ModelSessions>[1]) =>
      new ModelSessions(
        {
          async completeRoleTurn(role, request) {
            const turn = layoutToTurn(request.layout!);
            calls.push({ role, kind: request.taskProfile?.kind, messages: turn.messages.map((m) => m.text) });
            const last = turn.messages.at(-1)!.text;
            const slug = /"section":"([^"]+)"/.exec(last)?.[1] ?? "";
            const parsed =
              slug === "flow-browse-deck"
                ? { paragraphs: [{ text: "Uncited claim.", cites: [] }] }
                : request.taskProfile?.kind === "patch_repair"
                  ? { patch: [{ op: "replace", path: "/paragraphs/0/cites", value: ["FLOW-browse"] }] }
                  : { paragraphs: [{ text: `MODELTEXT for ${slug}.`, cites: [slug === "overview" ? "D-purpose" : "FLOW-signup"] }] };
            return { role, provider: "deepseek", model: "fake", text: JSON.stringify(parsed), parsed, usage: USAGE, costMicroUsd: 0 } as never;
          },
        },
        store,
      ),
  };
  const stage = Object.create(ArchitectureStage.prototype) as Record<string, unknown>;
  stage.modelGateway = gateway;
  stage.stateDb = stateDb;
  stage.now = () => 1_000_000;
  const warnings: string[] = [];
  stage.onLog = (_level: string, msg: string, fields: Record<string, unknown>) => warnings.push(`${msg} ${JSON.stringify(fields)}`);
  return { stage: stage as unknown as { writeNarrativeDocs(revisionId: string, draft: string | undefined): Promise<void> }, stateDb, calls, warnings };
}

describe("Q08: the architecture stage stores the narrative as doc_section nodes", () => {
  it("asks the narrativeWriter role once per section, repairs by patch, and stores cited paragraphs", async () => {
    const { stage, stateDb, calls, warnings } = setup();
    await stage.writeNarrativeDocs("rev-1", undefined);
    expect(warnings).toEqual([]);
    expect(calls.every((call) => call.role === "narrativeWriter")).toBe(true);
    const rows = stateDb.writer.all(`SELECT id, title, fields FROM nodes WHERE id LIKE 'doc:rev-1:%' ORDER BY id`) as Array<{ id: string; title: string; fields: string }>;
    const bySlug = new Map(rows.map((row) => [row.id.replace("doc:rev-1:", ""), JSON.parse(row.fields) as { narrative_basis: string; arch_role: string; paragraphs: Array<{ text: string; cites: string[] }> }]));
    expect([...bySlug.keys()].sort()).toEqual(["flow-browse-deck", "flow-sign-up", "overview"]);
    expect(bySlug.get("overview")).toMatchObject({ arch_role: "doc_section", narrative_basis: "model" });
    expect(bySlug.get("flow-sign-up")!.paragraphs[0]!.text).toContain("MODELTEXT");
    // The browse flow answered with an uncited paragraph, the patch added a cite.
    expect(bySlug.get("flow-browse-deck")).toMatchObject({ narrative_basis: "model" });
    expect(bySlug.get("flow-browse-deck")!.paragraphs[0]!.cites).toEqual(["FLOW-browse"]);
    expect(calls.filter((call) => call.kind === "patch_repair").length).toBeGreaterThanOrEqual(1);
    for (const row of bySlug.values()) for (const paragraph of row.paragraphs) expect(paragraph.cites.length).toBeGreaterThan(0);
    expect(warnings).toEqual([]);
  });

  it("forks of the sections share the plan-wide snapshot as their first message", async () => {
    const { stage, calls } = setup();
    await stage.writeNarrativeDocs("rev-2", undefined);
    const firsts = calls.filter((call) => call.kind !== "patch_repair").map((call) => call.messages[0]);
    expect(firsts.length).toBe(3);
    expect(new Set(firsts).size).toBe(1);
  });
});
