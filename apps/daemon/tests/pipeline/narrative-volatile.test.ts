// covers: AREA-PLAN — architecture narrative still calls the model when node fields hold epoch times (BUG-022)
import { afterEach, describe, expect, it } from "vitest";
import { bindKnowledgeGraph } from "@ef-harness/db";
import { ModelSessions } from "../../src/models/model-session.js";
import { layoutToTurn, setVolatileTextSink, type VolatileTextEvent } from "../../src/models/prompt-layout.js";
import { ArchitectureStage, stableNarrativeFields } from "../../src/pipeline/architecture-stage.js";
import type { PipelineActivity } from "../../src/pipeline/pipeline-activity.js";
import { installMigratedStateDbTemplate } from "./state-db-template.js";

const stateDbPool = installMigratedStateDbTemplate("narrative-volatile");

const USAGE = { inputTokens: 10, outputTokens: 1, cacheCreationInputTokens: 0, cacheReadInputTokens: 0, reasoningTokens: 0, totalTokens: 11, costMicroUsd: 0 };
const EPOCH_MS = 1796854030918;

afterEach(() => {
  setVolatileTextSink(undefined);
});

/** The narrative seed of narrative-stage.release.test.ts, with an epoch createdAt on a flow and a 13-digit id. */
function setup() {
  const { stateDb } = stateDbPool.open();
  bindKnowledgeGraph(stateDb).commitChangeSet({
    origin: "planner",
    author: "test",
    summary: "seed",
    nodes: [
      { op: "create", id: "D-purpose", kind: "decision", title: "product.purpose", text: "A swipe app for horse buyers.", status: "active", fields: { createdAt: EPOCH_MS } },
      {
        op: "create",
        id: "FLOW-1796856068034-signup",
        kind: "arch_node",
        title: "Sign up",
        text: "",
        status: "active",
        fields: { arch_role: "flow", steps: [{ actor: "visitor", action: "submits the form" }], createdAt: EPOCH_MS, updatedAt: EPOCH_MS },
      },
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
            const cite = slug === "overview" ? "D-purpose" : slug === "flow-sign-up" ? "FLOW-1796856068034-signup" : "FLOW-browse";
            const parsed = { paragraphs: [{ text: `MODELTEXT for ${slug}.`, cites: [cite] }] };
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
  stage.onLog = (_level: string, msg: string) => warnings.push(msg);
  const lines: PipelineActivity[] = [];
  stage.onPipelineActivity = (line: PipelineActivity) => lines.push(line);
  return {
    stage: stage as unknown as { writeNarrativeDocs(revisionId: string, draft: string | undefined): Promise<void> },
    stateDb,
    calls,
    warnings,
    lines,
  };
}

describe("BUG-022: epoch times in node fields do not turn the narrative into templates", () => {
  it("strips numeric time fields at any depth and keeps the rest", () => {
    expect(
      stableNarrativeFields({
        createdAt: EPOCH_MS,
        title: "Sign up",
        order: 2,
        format: "json",
        steps: [{ actor: "visitor", publishedAt: EPOCH_MS, seat: 3 }],
        updated_at: EPOCH_MS,
        when: "2026-12-10",
      }),
    ).toEqual({
      title: "Sign up",
      order: 2,
      format: "json",
      steps: [{ actor: "visitor", seat: 3 }],
      when: "2026-12-10",
    });
  });

  it("calls the model for every section, stores model prose, and names each section as it starts", async () => {
    const { stage, stateDb, calls, warnings, lines } = setup();
    const volatile: VolatileTextEvent[] = [];
    setVolatileTextSink((event) => volatile.push(event));

    await stage.writeNarrativeDocs("rev-bug22", undefined);

    // The model is called for each section; no fallback template is written for any of them.
    expect(calls.length).toBeGreaterThanOrEqual(3);
    expect(warnings.filter((msg) => msg === "architecture.narrative.fallback")).toEqual([]);
    const rows = stateDb.writer.all(`SELECT id, fields FROM nodes WHERE id LIKE 'doc:rev-bug22:%' ORDER BY id`) as Array<{ id: string; fields: string }>;
    const bySlug = new Map(rows.map((row) => [row.id.replace("doc:rev-bug22:", ""), JSON.parse(row.fields) as { narrative_basis: string; paragraphs: Array<{ text: string }> }]));
    expect(bySlug.get("overview")).toMatchObject({ narrative_basis: "model" });
    expect(bySlug.get("flow-sign-up")).toMatchObject({ narrative_basis: "model" });
    expect(bySlug.get("flow-sign-up")!.paragraphs[0]!.text).toContain("MODELTEXT");

    // The 13-digit id is not a stable-prompt violation that blocks the call; it is logged with its part.
    expect(volatile.every((event) => event.event === "prompt.volatile_text")).toBe(true);

    // One plain line per section, with no ids in it.
    const texts = lines.map((line) => line.text);
    expect(texts).toContain("Writing the overview section");
    expect(texts).toContain("Writing the flow sign up section");
    expect(texts.every((text) => !/1796856068034|FLOW-|D-purpose/.test(text))).toBe(true);
  });
});
