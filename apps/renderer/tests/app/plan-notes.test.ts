// covers: AREA-CENTER — answers taken from the owner's text, plan changes, a plan with no code, and reading progress
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DashboardShell } from "../../src/dashboard/DashboardShell.js";
import { headline } from "../../src/dashboard/now.js";
import { ReviewNotes } from "../../src/dashboard/PlanProduct.js";
import { ActivityStore } from "../../src/shell/activity-store.js";
import { control } from "../../src/shell/controls.js";
import { createDaemonSnapshot } from "../../src/shell/daemon-store.js";
import { createConnectedShell } from "../../src/shell/shell.js";
import type { CenterTabId, DaemonView } from "../../src/shell/types.js";

const projectInfo = { projectId: "p1", workItemId: "w1", workspaceDir: "C:/work/shop", title: "shop", phase: "plan_preview", stateDbPath: "C:/p/state.db", turnCount: 2, hasActiveCard: false };
const discovery = {
  phase: "plan_preview",
  readiness: { known: { openMustAsk: 0, openStandard: 0, settled: 1, totalApplicable: 1 }, canStart: { ready: true, disposition: "active", headline: "Ready", blockers: [] } },
  currentCard: null,
  chosenForYou: [],
  takenFromText: [{ criterionId: "product.audience", criterionLabel: "Who uses it", decisionId: "dec-1", value: "Shop staff", from: "your message", quote: "only the shop staff use it" }],
  planChanges: [
    { id: "dec-user-change-1", text: "Add a dark theme", state: "waiting" },
    { id: "dec-user-change-2", text: "Keep a sales log", state: "used" },
  ],
  planOnly: true,
  autopilotState: { enabled: false, halted: false, haltReason: null, haltCriterionId: null, badge: null, settledCriterionIds: [], remainingBlockers: [], reachedReadinessGate: false },
  openingReview: null,
  historySummary: { turnCount: 2, lastUpdatedAt: null, settledCriteria: [], deferredCriteria: [] },
};
const planPreview = { available: true, approved: false, waitingForExplicitStart: true, isFirstBuild: true, message: "First build waits for Start build.", taskCount: 3 };

function setup() {
  const connected = createConnectedShell({ snapshot: createDaemonSnapshot({ projectInfo, discovery, planPreview } as never) });
  const view = () => connected.shell.daemon.store.view();
  const requests = () => connected.client.sent.filter((message) => "method" in message && "id" in message) as unknown as { method: string; params: Record<string, unknown> }[];
  return { ...connected, view, requests };
}

function words(activeTab: CenterTabId, view: DaemonView = setup().view()): string {
  return renderToStaticMarkup(
    createElement(DashboardShell, {
      activeTab, view, projects: [], canvasStatus: "connected", latestCanvasReply: null,
      onSelectTab: () => {}, onCommand: () => {}, onDispatchCanvasRpc: () => {}, onSendPointToFix: () => false,
      activity: new ActivityStore(),
    }),
  ).replace(/<style[\s\S]*?<\/style>/g, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
}

describe("what the owner's text already said", () => {
  it("lists each answer with its words, and the changes asked for while planning", () => {
    for (const tab of ["now", "spec-plan"] as const) {
      const text = words(tab);
      expect(text).toContain("Taken from your text");
      expect(text).toContain("Who uses it: Shop staff");
      expect(text).toContain("only the shop staff use it");
      expect(text).toContain("Add a dark theme waiting");
      expect(text).toContain("Keep a sales log used");
      expect(text).not.toMatch(/product\.audience|dec-1|dec-user-change/);
    }
  });

  it("changes an answer with discovery.answer on the criterion", () => {
    const { shell, requests } = setup();
    shell.activate(control("discovery.answer", { questionId: "product.audience", freeText: "Everyone" }));
    const sent = requests().at(-1)!;
    expect(sent.method).toBe("discovery.answer");
    // harnessd rejects keys it does not know on this call.
    expect(sent.params).toEqual({ projectId: "p1", questionId: "product.audience", freeText: "Everyone" });
  });
});

describe("the product plan", () => {
  const product = {
    version1: ["Order for pickup"],
    later: [{ title: "Older orders", reason: "Today's are enough to start" }],
    assumptions: [{ text: "There is one owner account", ifWrong: "Each person needs their own" }],
    openPoints: [],
  };

  it("shows version 1, what comes later and why, and what was assumed", () => {
    const connected = createConnectedShell({ snapshot: createDaemonSnapshot({ projectInfo, discovery, planPreview: { ...planPreview, product } } as never) });
    for (const tab of ["now", "spec-plan"] as const) {
      const text = words(tab, connected.shell.daemon.store.view());
      expect(text).toContain("What version 1 does Order for pickup");
      expect(text).toContain("Comes later Older orders. Today&#x27;s are enough to start");
      expect(text).toContain("There is one owner account If not: Each person needs their own");
      expect(text).toContain("Tell me if one of these is wrong.");
    }
    expect(words("spec-plan")).not.toContain("What version 1 does");
  });
});

describe("weaker parts of this plan", () => {
  it("is shown only when there is something", () => {
    const connected = createConnectedShell({ snapshot: createDaemonSnapshot({ projectInfo, discovery, planPreview: { ...planPreview, reviewNotes: ["Two orders can get one number."] } } as never) });
    expect(words("spec-plan", connected.shell.daemon.store.view())).toContain("Weaker parts of this plan Two orders can get one number.");
    expect(words("spec-plan")).not.toContain("Weaker parts of this plan");
  });
});

describe("a plan with no code", () => {
  it("says so, offers to build it later, and warns of no missing build", () => {
    expect(words("now")).toContain("Plan finished. No code will be written");
    expect(words("spec-plan")).toContain("Build this plan");
    expect(words("spec-plan")).not.toContain("Ready to build");
    const preview = words("preview");
    expect(preview).toContain("Build this plan");
    expect(preview).not.toMatch(/Waiting for build|No running preview server|Start Build/);
    expect(words("board")).toContain("Plan finished. No code will be written");
    const ship = words("ship");
    expect(ship).toContain("There is nothing to ship until you build the app.");
    expect(ship).not.toContain("Ready to publish?");
  });
});

describe("reading a long text", () => {
  it("says which part and how long the text is", () => {
    const view = { ...setup().view(), discoveryActivity: { active: true, stage: "reading_text", label: "Thinking — Reading your text: part 2 of 3", detail: "48,120 characters", startedAt: 1 } };
    expect(headline(view as DaemonView)).toBe("Reading your text: part 2 of 3 (48,120 characters)");
  });
});

describe("the plan screen", () => {
  const product = { version1: ["Order for pickup"], later: [{ title: "Older orders", reason: "Not needed to start" }], assumptions: [], openPoints: [] };
  const plan = { status: "ready", stage: "plan_preview", approved: false, error: null, features: [{ id: "F-ORDER", title: "Orders", dependsOn: [] }], tasks: [{ taskId: "F-ORDER-T1", featureId: "F-ORDER", title: "Order form", band: 1, level: "L1", writeScope: ["src/order/form.ts"], dependsOn: [], implementsRequirementIds: [] }], exportedFiles: ["plans/master-plan.md"] };

  it("starts with version 1, one cost line, the weaker parts and Start build, and folds the rest under Details", () => {
    const budget = { projectId: "p1", spentMicroUsd: 970_000, capMicroUsd: 10_000_000, dailySpentMicroUsd: null, dailyCapMicroUsd: null };
    const connected = createConnectedShell({ snapshot: createDaemonSnapshot({ projectInfo, discovery: { ...discovery, planOnly: false }, plan, planPreview: { ...planPreview, product, plannedCostLabel: "~$1.22", reviewNotes: ["Two orders can get one number."] } } as never) });
    const text = words("spec-plan", { ...connected.shell.daemon.store.view(), budget } as never);
    const at = (part: string): number => {
      expect(text).toContain(part);
      return text.indexOf(part);
    };
    const order = [at("What version 1 does"), at("Comes later"), at("Spent so far $0.97 · The build about $1.22 · Your limit $10.00"), at("Weaker parts of this plan"), at("▶ Start build"), at("Details")];
    expect(order).toEqual([...order].sort((a, b) => a - b));
    const first = text.slice(0, at("Details"));
    expect(first).not.toMatch(/work units|Workers|WI-PROJECT|\bw1\b|L1|src\/|master-plan|Crew/);
  });
});

describe("the cost line of the plan screen", () => {
  it("reads the money spent once the estimate is in", () => {
    const { shell, requests } = setup();
    shell.activate("plan:forecast");
    shell.notePlanRpcResult("plan.get", { plan: null, planPreview: null, forecast: { estimatedBuildCostLowUsd: 1, estimatedBuildCostHighUsd: 2 } });
    expect(requests().at(-1)!.method).toBe("budget.status");
  });
});

it("shows every weaker part, the later ones behind one click", () => {
  const notes = Array.from({ length: 7 }, (_, index) => `Weak part ${String(index + 1)}.`);
  const html = renderToStaticMarkup(createElement(ReviewNotes, { notes }));
  for (const note of notes) expect(html).toContain(note);
  expect(html).toContain("Show 2 more");
});
