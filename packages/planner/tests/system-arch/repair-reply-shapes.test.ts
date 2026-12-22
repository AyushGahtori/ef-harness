// covers: EF_BACKEND_PLAN N1, N2, N4 — no repair reply can cost the draft, trivial mistakes cost no model call
import { describe, expect, it } from "vitest";
import { parseArchitectOutput } from "../../src/system-arch/architect-schema.js";
import { applyRepairResponse, unwrapDraft } from "../../src/system-arch/repair-response.js";
import { kitchenJson } from "./kitchen-fixture.js";

type Draft = Record<string, unknown> & {
  feature_map: { id: string; title: string }[];
  entities: { id: string; table: string; relations?: unknown; fields: Record<string, unknown>[] }[];
};

const base = kitchenJson();
const parsedBase = JSON.parse(base) as Draft;
const change = { op: "replace", path: "/feature_map/0/title", value: "Renamed" };

function draftAfter(reply: unknown): Draft {
  const outcome = applyRepairResponse(typeof reply === "string" ? reply : JSON.stringify(reply), base);
  expect(outcome.kind).toBe("draft");
  return JSON.parse(outcome.kind === "draft" ? outcome.draft : "{}") as Draft;
}

describe("a repair reply never costs the draft", () => {
  it.each([
    ["a plain patch", { patch: [change] }],
    ["a patch wrapped as {ok, value}", { ok: true, value: [change] }],
    ["a change that is not in a list", change],
    ["a patch under {result}", { result: { patch: [change] } }],
    ["a patch under {operations}", { operations: [change] }],
    ["a patch in a code fence", `Here it is:\n\`\`\`json\n${JSON.stringify({ patch: [change] })}\n\`\`\``],
  ])("takes %s and keeps everything else", (_name, reply) => {
    const next = draftAfter(reply);
    expect(next.feature_map[0]?.title).toBe("Renamed");
    expect({ ...next, feature_map: parsedBase.feature_map }).toEqual(parsedBase);
    expect(next.feature_map).toHaveLength(parsedBase.feature_map.length);
  });

  it("merges a reply that holds only the corrected section", () => {
    const corrected = { ...parsedBase.entities[0]!, table: "renamed_table" };
    const next = draftAfter({ entities: [corrected] });
    expect(next.entities).toHaveLength(parsedBase.entities.length);
    expect(next.entities[0]?.table).toBe("renamed_table");
    expect(next.feature_map).toEqual(parsedBase.feature_map);
  });

  it.each([
    ["a full reply with fewer features", { ...parsedBase, feature_map: parsedBase.feature_map.slice(0, 1) }],
    ["a full reply with an emptied section", { ...parsedBase, entities: [] }],
    ["a patch that removes a feature", { patch: [{ op: "remove", path: "/feature_map/0" }] }],
    ["a patch that removes a section", { patch: [{ op: "remove", path: "/diagrams" }] }],
    ["a cut-off reply", '{"patch": [{"op": "replace",'],
    ["prose", "I fixed it."],
    ["an unrelated object", { ok: true }],
    ["an empty reply", ""],
  ])("refuses %s", (_name, reply) => {
    const outcome = applyRepairResponse(typeof reply === "string" ? reply : JSON.stringify(reply), base);
    expect(outcome.kind).toBe("failed");
  });

  it("unwraps a wrapped first draft", () => {
    expect(JSON.parse(unwrapDraft(JSON.stringify({ ok: true, value: parsedBase })))).toEqual(parsedBase);
    expect(unwrapDraft(base)).toBe(base);
  });
});

describe("trivial shape mistakes are fixed in code", () => {
  it("passes the shape check for the two mistakes of 2026-12-22, and counts each clean-up", () => {
    const draft = JSON.parse(base) as Draft;
    const field = draft.entities[0]!.fields[0]!;
    field.default = "";
    field.enum = [];
    delete draft.entities[0]!.relations;
    delete draft.events;
    draft.entities[0]!.id = ` ${draft.entities[0]!.id} `;
    (draft as Record<string, unknown>).ok = true;

    const parsed = parseArchitectOutput(JSON.stringify(draft));

    expect(parsed.kind).toBe("skeleton");
    if (parsed.kind !== "skeleton") return;
    expect(parsed.cleanups).toMatchObject({
      removed_empty_value: 1,
      removed_empty_enum: 1,
      added_empty_list: 2,
      removed_unknown_key: 1,
      trimmed_text: 1,
    });
    expect(parsed.skeleton.entities[0]?.fields[0]).not.toHaveProperty("default");
  });

  it("does not invent missing real content", () => {
    const draft = JSON.parse(base) as Record<string, unknown>;
    delete draft.stack;
    delete draft.diagrams;
    expect(parseArchitectOutput(JSON.stringify(draft)).kind).toBe("invalid");
  });
});
