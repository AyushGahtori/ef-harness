// covers: AREA-CENTER — the chat card, header words, side panel data and activity line for a plan with no code
import { describe, expect, it } from "vitest";
import { questionRows } from "../src/gui/context-panel-view.js";
import { BUILD_LATER, layoutBanners, PLAN_ONLY_TEXT, phaseLabel } from "../src/gui/view-model.js";
import { readDiscoveryQaEntries } from "../src/server/context-panel.js";
import { readDiscoveryNotes } from "../src/server/discovery-notes.js";
import { PlanForms, REVIEW_PLAN, START_BUILD } from "../src/server/forms.js";
import type { HarnessdClient } from "../src/server/harnessd/client.js";
import { describePlan, readPlanSummary } from "../src/server/plan-flow.js";
import { statusHeader } from "../src/server/thinking.js";

const snapshot = {
  sections: {
    discovery: {
      planOnly: true,
      takenFromText: [{ criterionId: "product.audience", criterionLabel: "Who uses it", decisionId: "dec-1", value: "Shop staff", from: "README.md", quote: "only the shop staff use it" }],
      planChanges: [{ id: "dec-user-change-1", text: "Add a dark theme", state: "waiting" }],
    },
  },
};
const planGet = { planPreview: { available: true, approved: false, taskCount: 3, message: "First build waits for Start build." }, plan: { planId: "p" } };

async function planCard(discovery: unknown) {
  const created: Array<{ title: string; fields: Array<{ title: string; description: string; default: string; options: Array<{ value: string; label: string }> }> }> = [];
  const client = {
    call: async (method: string) => (method === "plan.get" ? planGet : method === "snapshot.get" ? discovery : {}),
  } as unknown as HarnessdClient;
  const forms = new PlanForms(client, { create: async (input) => (created.push(input as never), { id: "form-1" }) }, async () => undefined, () => undefined, { openSettings: () => undefined });
  await forms.offer("s");
  return created[0]!;
}

describe("a plan with no code, in the chat", () => {
  it("offers to build it later and preselects nothing that builds", async () => {
    const card = await planCard(snapshot);
    expect(card.title).toBe(PLAN_ONLY_TEXT);
    const field = card.fields[0]!;
    expect(field.title).toContain(PLAN_ONLY_TEXT);
    expect(field.description).not.toContain("Start build");
    expect(field.default).toBe(REVIEW_PLAN);
    expect(field.options.find((option) => option.value === START_BUILD)!.label).toBe(BUILD_LATER);
  });

  it("keeps the usual card otherwise", async () => {
    const card = await planCard({ sections: {} });
    expect(card.title).toBe("Start build?");
    expect(card.fields[0]!.default).toBe(START_BUILD);
  });

  it("says so in the header, the banner and the plan summary", () => {
    expect(phaseLabel("plan_only")).toBe(PLAN_ONLY_TEXT);
    const banner = layoutBanners({ backends: [], now: 0, session: { gate: false, budget: undefined, stopped: { stage: "plan_preview", error: null }, planOnly: true } }).session[0]!;
    expect(banner.detail).toContain(PLAN_ONLY_TEXT);
    expect(banner.detail).not.toContain("start the build");
    expect(describePlan(readPlanSummary(planGet), true)).toBe(`${PLAN_ONLY_TEXT}. The plan: 3 tasks.`);
  });
});

describe("what the side panel reads", () => {
  it("keeps the answers from the text, the changes and where each answer came from", () => {
    expect(readDiscoveryNotes(snapshot)).toMatchObject({ planOnly: true, takenFromText: [{ value: "Shop staff", from: "README.md" }], planChanges: [{ state: "waiting" }] });
    expect(readDiscoveryNotes({})).toEqual({ planOnly: false, takenFromText: [], planChanges: [] });
    const entries = readDiscoveryQaEntries({ entries: [{ criterionId: "product.audience", question: "Who uses it?", answer: "Shop staff", source: "message", fromText: "README.md" }] })!;
    expect(questionRows(entries)[0]!.marks).toEqual(["From README.md"]);
  });

  it("says which part of a long text is being read, and how long it is", () => {
    const event = { type: "discovery.activity", payload: { active: true, stage: "reading_text", label: "Thinking — Reading your text: part 2 of 3", detail: "48,120 characters" } };
    expect(statusHeader(event as never)).toBe("Reading your text: part 2 of 3 (48,120 characters)");
  });
});

describe("the plan view", () => {
  it("shows version 1, what comes later, what was assumed and what the review still sees", () => {
    const product = { version1: ["Order for pickup"], later: [{ title: "Older orders", reason: "Not needed to start" }], assumptions: [{ text: "One owner account", ifWrong: "" }], openPoints: [] };
    const { details } = readPlanSummary({ planPreview: { ...planGet.planPreview, product, reviewNotes: ["Two orders can get one number."] } });
    for (const part of ["Version 1 does this:\n- Order for pickup", "This comes later:\n- Older orders: Not needed to start", "I assumed:\n- One owner account", "Tell me if one of these is wrong.", "What the review still sees:\n- Two orders can get one number."]) {
      expect(details).toContain(part);
    }
    expect(readPlanSummary(planGet).details).toBe("");
  });
});
