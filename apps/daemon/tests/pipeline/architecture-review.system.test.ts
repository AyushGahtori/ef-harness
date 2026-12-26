// covers: AREA-PLAN — the accepted design is walked case by case, what blocks is repaired once, and only that is walked again
import { describe, expect, it } from "vitest";
import type { ModelGateway } from "../../src/models/model-gateway.js";
import { ArchitectureStage } from "../../src/pipeline/architecture-stage.js";
import { designForWalk, runReviewedArchitecture } from "../../src/pipeline/architecture-review.js";
import { readPlanReview, reviewNotes } from "../../src/pipeline/plan-walk.js";
import { kitchenInput, kitchenJson } from "../../../../packages/planner/tests/system-arch/kitchen-fixture.js";
import { installMigratedStateDbTemplate } from "./state-db-template.js";

const stateDbPool = installMigratedStateDbTemplate("arch-review");

/** The kitchen design with a mark that lets only one row of each kind exist: the second one replaces the first. */
function overwriting(): { draft: string; table: string; path: string } {
  const raw = JSON.parse(kitchenJson()) as { entities: { table: string; fields: Record<string, unknown>[] }[] };
  raw.entities[0]!.fields.push({ name: "kind", type: "text", nullable: false, unique: true });
  return { draft: JSON.stringify(raw), table: raw.entities[0]!.table, path: `/entities/0/fields/${String(raw.entities[0]!.fields.length - 1)}/unique` };
}

const FINDING = { case: "CAP-add", step: "add the second one", section: "entities", problem: "Adding a second one replaces the first.", change: "Drop the unique mark on kind.", severity: "blocks" };

/** A reviewer and a repairer in one: each walk takes the next answer, a repair call gets the patch. */
function scripted(walks: unknown[], patch: unknown) {
  const asked: { label: string; text: string }[] = [];
  const gateway = {
    routingSummary: () => ({ configured: true }),
    adapterForRole: () => ({
      completeJson: async (call: { activityLabel: string; messages: { text: string }[] }) => {
        asked.push({ label: call.activityLabel, text: call.messages[0]!.text });
        const parsed = call.activityLabel.endsWith("repair") ? patch : walks.shift();
        if (parsed === undefined) throw new Error("no more answers");
        return { parsed, text: JSON.stringify(parsed) };
      },
    }),
  } as unknown as ModelGateway;
  return { gateway, asked };
}

async function reviewed(walks: unknown[], patch: unknown = {}) {
  const { stateDb } = stateDbPool.open();
  const { draft, table, path } = overwriting();
  const stage = new ArchitectureStage({ stateDb, canvasSession: undefined as never, model: { complete: () => draft }, now: () => 1_700_000_000_000 });
  const input = kitchenInput();
  const { gateway, asked } = scripted(walks, typeof patch === "function" ? patch(path) : patch);
  const result = await runReviewedArchitecture(
    stage,
    { gateway, stateDb, brief: "A kitchen app", decisions: [] },
    { decisions: input.decisions, requirements: input.requirements, researchFacts: input.researchFacts, crossCuttingRules: input.crossCuttingRules, projectKind: "web_saas", revisionId: "arch-1" },
  );
  const columns = () => (JSON.parse(result.status === "accepted" ? result.synthesis.lastDraftRaw! : "{}") as { entities: { table: string; fields: { name: string; unique?: boolean }[] }[] }).entities.find((item) => item.table === table)!.fields;
  return { result, asked, record: readPlanReview(stateDb).architecture!, notes: reviewNotes(readPlanReview(stateDb)), columns };
}

const drop = (path: string) => ({ patch: [{ op: "remove", path }] });

describe("the walk through the design", () => {
  it("finds what overwrites, repairs it once and is then clean", async () => {
    const run = await reviewed([{ findings: [FINDING] }, { findings: [] }], drop);
    expect(run.asked.map((call) => call.label)).toEqual(["Architecture · walk-through", "Architecture · repair", "Architecture · walk-through again"]);
    expect(run.asked[0]!.text).toContain("kind text unique");
    expect(run.asked[2]!.text).toContain("check_again");
    expect(run.columns().find((field) => field.name === "kind")!.unique).toBeFalsy();
    expect(run.record).toMatchObject({ ran: true, repaired: 1, open: [] });
    expect(run.notes).toEqual([]);
  });

  it("shows what is still wrong after the one repair", async () => {
    const run = await reviewed([{ findings: [FINDING] }, { findings: [FINDING] }], drop);
    expect(run.asked).toHaveLength(3);
    expect(run.record.repaired).toBe(0);
    expect(run.notes).toEqual(["Adding a second one replaces the first. Suggested change: Drop the unique mark on kind."]);
  });

  it("repairs what only works badly too, while a design is still cheap to change", async () => {
    const run = await reviewed([{ findings: [{ ...FINDING, severity: "weak" }] }, { findings: [] }], drop);
    expect(run.asked).toHaveLength(3);
    expect(run.columns().find((field) => field.name === "kind")!.unique).toBeFalsy();
    expect(run.record).toMatchObject({ repaired: 1, open: [] });
  });

  it("shows the reviewer what each address does, where its own repairs are written", () => {
    const does = "lists the bookings with status booked; cancelled ones are left out";
    const design = designForWalk(JSON.stringify({ contracts: [{ id: "contract:day", method: "GET", route: "/api/bookings", schema: does, response_type: "{ status: string }[]" }] }));
    expect(JSON.stringify(design!.contracts)).toContain(does);
  });

  it("changes nothing when the walk works", async () => {
    const run = await reviewed([{ findings: [] }]);
    expect(run.asked).toHaveLength(1);
    expect(run.result).toMatchObject({ status: "accepted", revisionId: "arch-1" });
    expect(run.notes).toEqual([]);
  });

  it("adds nothing that is outside version 1", async () => {
    const run = await reviewed([{ findings: [{ ...FINDING, needs_new_feature: true }] }], drop);
    expect(run.asked).toHaveLength(1);
    expect(run.record).toMatchObject({ open: [], later: [expect.objectContaining({ case: "CAP-add" })] });
    expect(run.notes).toEqual(["Left for after version 1: Adding a second one replaces the first."]);
  });

  it("keeps the design and says so when the reviewer cannot be read, and when the repair cannot be used", async () => {
    const unread = await reviewed([{ answer: "looks good" }]);
    expect(unread.result.status).toBe("accepted");
    // Asked once more before giving up.
    expect(unread.asked).toHaveLength(2);
    expect(unread.notes).toEqual(["Nobody checked the design for gaps: the second AI answer could not be read. A mistake there may only show while the app is built or when you try it."]);

    const unrepaired = await reviewed([{ findings: [FINDING] }], { nothing: true });
    expect(unrepaired.result).toMatchObject({ status: "accepted", revisionId: "arch-1" });
    expect(unrepaired.record.open).toHaveLength(1);
  });

  it("repairs what code alone finds, also when the reviewer finds nothing", async () => {
    const raw = JSON.parse(kitchenJson()) as { contracts: Record<string, unknown>[]; entities: { fields: Record<string, unknown>[] }[] };
    Object.assign(raw.contracts[0]!, { method: "POST", route: "/api/orders", request_type: "{ idempotencyKey: string /* max 64 */; note: string /* max 80 */ }", response_type: "{ id: string }", statuses: [{ code: 201, when: "placed" }, { code: 200, when: "the key was seen before" }] });
    raw.entities[0]!.fields.push({ name: "idempotency_key", type: "text", nullable: true, unique: false });
    const { stateDb } = stateDbPool.open();
    const stage = new ArchitectureStage({ stateDb, canvasSession: undefined as never, model: { complete: () => JSON.stringify(raw) }, now: () => 1_700_000_000_000 });
    const input = kitchenInput();
    const { gateway, asked } = scripted([{ findings: [] }, { findings: [] }], { patch: [{ op: "add", path: "/contracts/0/statuses/-", value: { code: 409, when: "the same key with other content" } }] });
    await runReviewedArchitecture(
      stage,
      { gateway, stateDb, brief: "A kitchen app", decisions: [] },
      { decisions: input.decisions, requirements: input.requirements, researchFacts: input.researchFacts, crossCuttingRules: input.crossCuttingRules, projectKind: "web_saas", revisionId: "arch-1" },
    );
    const repair = asked.find((call) => call.label === "Architecture · repair");
    expect(repair?.text).toContain("sent again");
  });
});
