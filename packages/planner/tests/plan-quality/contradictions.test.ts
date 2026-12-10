// covers: AREA-PLAN — contradictions
import { describe, expect, it } from "vitest";
import { findContradictions, type ArchitectureFacts } from "../../src/plan-quality/index.js";

function task(number: number, opts: { feature?: string; scope?: string; steps?: string[]; edge?: string[]; verify?: string[] }): string {
  const n = String(number).padStart(3, "0");
  return [
    `## Task ${n} Title`,
    `- Task ID & Wave: Task ${n} / wave 1 (${opts.feature ?? "F-Deck"}-T${n})`,
    "- Depends On: none",
    `- Owned Write Scope: ${opts.scope ?? "\u0060src/deck/**\u0060"}`,
    "#### Scope And Implementation Requirements",
    ...(opts.steps ?? ["Do work."]).map((s) => `- [ ] ${s}`),
    "#### Edge Cases And Failure Modes",
    ...(opts.edge ?? []).map((s) => `- ${s}`),
    "#### Verification, Testing And Acceptance Criteria",
    ...(opts.verify ?? []).map((s) => `- ${s}`),
  ].join("\n");
}

const architecture: ArchitectureFacts = {
  contracts: [
    { id: "SwipeRequest", route: "POST /api/swipes", ts: "interface SwipeRequest { targetId: string; direction: 'left' | 'right'; note?: string }" },
    { id: "MatchDto", route: "GET /api/matches/:id", ts: "interface MatchDto { id: string; at: number }" },
  ],
  featureRoots: { "F-Deck": "src/deck", "F-Matches": "src/matches" },
  appendOnly: ["Swipe"],
};

describe("findContradictions", () => {
  it("route_not_in_contracts: positive and negative", () => {
    const bad = findContradictions(task(20, { steps: ["Serve `POST /api/swipe` for the deck."] }), architecture);
    expect(bad).toEqual([expect.objectContaining({ type: "route_not_in_contracts", taskNumber: 20 })]);
    expect(findContradictions(task(20, { steps: ["Serve `POST /api/swipes` for the deck."] }), architecture)).toEqual([]);
    // Path parameter spelling does not matter.
    expect(findContradictions(task(21, { steps: ["Serve GET /api/matches/{matchId}."] }), architecture)).toEqual([]);
  });

  it("file_outside_feature_root: positive and negative", () => {
    const bad = findContradictions(task(30, { scope: "`src/matches/x.ts`" }), architecture);
    expect(bad.map((i) => i.type)).toEqual(["file_outside_feature_root"]);
    expect(findContradictions(task(30, { scope: "`src/deck/x.ts`, `.agent-handoffs/task-030.md`" }), architecture)).toEqual([]);
    expect(findContradictions(task(30, { scope: "`e2e/a.ts`" }), { ...architecture, sharedRoots: ["e2e"] })).toEqual([]);
  });

  it("duplicate_route_owner: positive and negative", () => {
    const md = [
      task(1, { steps: ["Implement `POST /api/swipes` handler."] }),
      task(2, { steps: ["Implement `POST /api/swipes` handler again."] }),
    ].join("\n\n");
    const issues = findContradictions(md, architecture);
    expect(issues).toEqual([expect.objectContaining({ type: "duplicate_route_owner", taskNumber: 2, otherTask: 1 })]);
    const calls = [
      task(1, { steps: ["Implement `POST /api/swipes` handler."] }),
      task(2, { steps: ["Call `POST /api/swipes` from the client."] }),
    ].join("\n\n");
    expect(findContradictions(calls, architecture)).toEqual([]);
  });

  it("duplicate_export_owner: positive and negative", () => {
    const md = [
      task(1, { steps: ["Create the module exporting `createSwipe`."].map((s) => s.replace("exporting", "export")) }),
      task(2, { steps: ["Add export `createSwipe` to the barrel."] }),
    ].join("\n\n");
    expect(findContradictions(md, architecture).map((i) => i.type)).toEqual(["duplicate_export_owner"]);
    const distinct = [
      task(1, { steps: ["Add export `createSwipe`."] }),
      task(2, { steps: ["Add export `listSwipes`."] }),
    ].join("\n\n");
    expect(findContradictions(distinct, architecture)).toEqual([]);
  });

  it("check_field_not_in_dto: positive and negative", () => {
    const bad = findContradictions(task(5, { verify: ["expect(SwipeRequest.userId).toBe('u')"] }), architecture);
    expect(bad).toEqual([expect.objectContaining({ type: "check_field_not_in_dto", taskNumber: 5 })]);
    expect(findContradictions(task(5, { verify: ["expect(SwipeRequest.targetId).toBe('u')"] }), architecture)).toEqual([]);
    const body = findContradictions(task(6, { verify: ["SwipeRequest input: { targetId: 'a', mood: 'x' }"] }), architecture);
    expect(body.map((i) => i.type)).toEqual(["check_field_not_in_dto"]);
    expect(findContradictions(task(6, { verify: ["SwipeRequest input: { targetId: 'a', note: 'x' }"] }), architecture)).toEqual([]);
  });

  it("delete_on_append_only: positive and negative", () => {
    const bad = findContradictions(task(34, { steps: ["Clear all swipes for a user on undo."] }), architecture);
    expect(bad).toEqual([expect.objectContaining({ type: "delete_on_append_only", taskNumber: 34 })]);
    expect(findContradictions(task(34, { edge: ["Never delete swipes; append a reversal row instead."] }), architecture)).toEqual([]);
    expect(findContradictions(task(34, { steps: ["Clear the draft cache on undo."] }), architecture)).toEqual([]);
  });

  it("accepts parsed tasks as input and reports nothing for a consistent plan", () => {
    expect(findContradictions([], architecture)).toEqual([]);
  });
});
