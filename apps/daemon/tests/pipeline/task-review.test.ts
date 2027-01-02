// covers: AREA-PLAN — each feature's tasks are walked, what blocks a case is patched once, and a bad patch is thrown away
import { describe, expect, it } from "vitest";
import type { ModelGateway } from "../../src/models/model-gateway.js";
import { fixesForWorker, readPlanReview, reviewNotes } from "../../src/pipeline/plan-walk.js";
import { reviewBeforeTexts, reviewTasks } from "../../src/pipeline/task-review.js";

/** The part of a completed feature the review reads. */
/** The completed feature the review reads: its plan (tasks and journey) and the worker briefs. */
type CompletedFeature = {
  featurePlan: { tasks: { goal: string; wiringNeeds?: unknown }[]; journey: unknown[] };
  workerBriefs: unknown[];
};

const task = (id: string, goal: string, extra: object = {}) => ({
  id, goal, writeScope: [`src/loans/${id}.ts`], files: [`src/loans/${id}.ts`], touches: ["route"], requirementIds: [], dependsOn: [], level: "Junior",
  behaviors: [goal], taskType: "leaf", integrationSlot: null, contractIds: [], entityIds: [], exports: [], consumes: [], checks: [], ...extra,
});
const form = task("loan-form", "Send the tool to POST /api/loans.", { wiringNeeds: [{ kind: "route", path: "/loans", symbol: "Loans" }] });
const plan = {
  schema: "feature-planner@1", featureId: "F-Loans", tasks: [form],
  integration: task("loans-done", "Join the parts.", { taskType: "integration", dependsOn: ["loan-form"] }),
  journeyCheck: {}, journey: [],
};
const FINDING = { case: "REQ-lend", step: "send the loan", section: "loan-form", problem: "The form and the server call the tool by different names.", change: "Send toolId.", severity: "blocks" };
const formId = (feature: string): string => (feature === "F-Loans" ? "loan-form" : `${feature.slice(2).toLowerCase()}-form`);
const planFor = (feature: string) =>
  feature === "F-Loans" ? plan : { ...plan, featureId: feature, tasks: [task(formId(feature), form.goal)], integration: task(`${formId(feature)}-done`, "Join the parts.", { taskType: "integration", dependsOn: [formId(feature)] }) };
const patchFor = (feature: string) => ({ addTasks: [], changeTasks: [{ id: formId(feature), goal: `Send toolId to POST /api/${feature === "F-Loans" ? "loans" : feature.slice(2).toLowerCase()}.` }], removeTaskIds: [], reasons: ["name"] });

async function reviewed(walks: unknown[], options: { patch?: unknown; rerunFails?: boolean; configured?: boolean; features?: readonly string[]; refuses?: (goals: readonly string[]) => string | null; patches?: unknown[]; findings?: (goals: readonly string[]) => readonly object[] | null } = {}) {
  const meta = new Map<string, string>();
  const stateDb = { writer: { all: () => [] }, getMeta: (key: string) => meta.get(key) ?? null, setMeta: (key: string, value: string) => void meta.set(key, value) } as never;
  const asked: { label: string; text: string }[] = [];
  let open = 0;
  let mostAtOnce = 0;
  const gateway = {
    routingSummary: () => ({ configured: options.configured !== false }),
    adapterForRole: () => ({
      completeJson: async (call: { activityLabel: string; messages: { text: string }[] }) => {
        asked.push({ label: call.activityLabel, text: call.messages[0]!.text });
        const feature = call.activityLabel.split(" ")[0]!;
        open += 1;
        if (call.activityLabel.endsWith("repair")) mostAtOnce = Math.max(mostAtOnce, open);
        await new Promise((resolve) => setImmediate(resolve));
        open -= 1;
        return { parsed: call.activityLabel.endsWith("repair") ? (options.patches?.shift() ?? options.patch ?? patchFor(feature)) : walks.shift() };
      },
    }),
  } as unknown as ModelGateway;
  const completedFeatures = Object.fromEntries((options.features ?? ["F-Loans"]).map((id) => [id, { completedAt: 1, featurePlan: planFor(id), sealReceipt: {}, workerBriefs: [[formId(id), {}]] }])) as never;
  const goals = (): string[] => Object.values(completedFeatures as Record<string, CompletedFeature>).map((feature) => feature.featurePlan.tasks[0]!.goal);
  const checked: string[][] = [];
  const seen: string[] = [];
  const first = { ok: true, planId: "first" } as never;
  const kept: string[] = [];
  const result = await reviewTasks({
    ...(options.findings === undefined ? {} : { findings: () => options.findings!(goals()) as never }),
    gateway,
    stateDb,
    result: first,
    completedFeatures,
    requirements: (options.features ?? ["F-Loans"]).map((id) => ({ id: "REQ-lend", featureId: id, title: "Lend", ears: "When a tool is lent, the app shall keep the loan.", oracleSketch: "" })),
    contracts: [],
    keep: (_featureId, feature) => void kept.push((feature.featurePlan.tasks[0] as { goal: string }).goal),
    check: async () => {
      checked.push(goals());
      return options.refuses?.(goals()) ?? (options.rerunFails === true && goals().some((goal) => goal.includes("toolId")) ? "traceability_gate_failed: no task keeps the loan" : null);
    },
    rerun: async () => {
      seen.push(goals().join(" | "));
      return { ok: true, planId: goals().join(" | ") } as never;
    },
  });
  return { mostAtOnce, fixes: JSON.parse(meta.get("plan_review_fixes") ?? "{}") as Record<string, string[]>, asked, seen, kept, checked, result: result as unknown as { planId: string }, record: readPlanReview(stateDb).tasks!, consistency: readPlanReview(stateDb).consistency, feature: (completedFeatures as Record<string, CompletedFeature>)["F-Loans"]!, goals: goals() };
}

describe("the walk through a feature's tasks", () => {
  it("patches what blocks a case, plans again, and walks only that case again", async () => {
    const run = await reviewed([{ findings: [FINDING] }, { findings: [] }]);
    expect(run.asked.map((call) => call.label)).toEqual(["F-Loans · walk-through", "F-Loans · walk repair", "F-Loans · walk-through again"]);
    expect(run.seen).toEqual(["Send toolId to POST /api/loans."]);
    expect(run.feature.featurePlan.tasks[0]!.wiringNeeds).toEqual(form.wiringNeeds);
    expect(run.feature.workerBriefs).toEqual([]);
    expect(run.kept).toEqual(["Send toolId to POST /api/loans."]);
    expect(run.result.planId).toContain("toolId");
    expect(run.record).toMatchObject({ ran: true, repaired: 1, open: [] });
  });

  it("changes nothing when the walk works", async () => {
    const run = await reviewed([{ findings: [] }]);
    expect(run.asked).toHaveLength(1);
    expect(run.seen).toEqual([]);
    expect(run.result.planId).toBe("first");
  });

  it("keeps the plan as it was when the repaired one fails a check, says why, and asks for one more patch", async () => {
    const run = await reviewed([{ findings: [FINDING] }], { rerunFails: true });
    // Refused plans are only checked: nothing is planned in full, so no task text is written for them.
    expect(run.seen).toEqual([]);
    expect(run.feature.featurePlan).toBe(plan);
    expect(run.asked.filter((call) => call.label.endsWith("repair"))).toHaveLength(2);
    expect(run.asked.at(-1)!.text).toContain("no task keeps the loan");
    // The last check is of the plan as it was, so what is recorded matches it again.
    expect(run.checked.at(-1)).toEqual([form.goal]);
    expect(run.record).toMatchObject({ repaired: 0, open: [expect.objectContaining({ case: "REQ-lend" })], refused: [expect.stringContaining("no task keeps the loan")] });
  });

  it("keeps the good patch of one feature when the patch of another is refused", async () => {
    const refuses = (goals: readonly string[]): string | null => (goals.some((goal) => goal.includes("/api/returns")) ? "feature_plan_rejected: two tasks write one file" : null);
    const run = await reviewed(
      [{ findings: [FINDING] }, { findings: [{ ...FINDING, section: "returns-form" }] }, { findings: [] }],
      { features: ["F-Loans", "F-Returns"], refuses },
    );
    expect(run.goals).toEqual(["Send toolId to POST /api/loans.", form.goal]);
    expect(run.seen).toEqual([`Send toolId to POST /api/loans. | ${form.goal}`]);
    expect(run.record).toMatchObject({ repaired: 1, open: [expect.objectContaining({ section: "returns-form" })], refused: [expect.stringContaining("F-Returns")] });
  });

  it("repairs what stops a case of version 1, however large; only a nice thing more waits; and says when it could not run", async () => {
    const extra = await reviewed([{ findings: [{ ...FINDING, severity: "weak", needs_new_feature: true }] }]);
    expect(extra.asked).toHaveLength(1);
    expect(extra.record).toMatchObject({ open: [], later: [expect.objectContaining({ case: "REQ-lend" })] });
    const large = await reviewed([{ findings: [{ ...FINDING, needs_new_feature: true }] }, { findings: [] }]);
    expect(large.asked.map((call) => call.label)).toContain("F-Loans · walk repair");
    expect(large.record).toMatchObject({ repaired: 1, later: [] });

    const off = await reviewed([], { configured: false });
    expect(off.asked).toEqual([]);
    expect(off.record).toMatchObject({ ran: false, reason: "no AI is set up (1 of 1 features)" });
  });
});

describe("a fault is repaired where it can be", () => {
  const two = { features: ["F-Loans", "F-Returns"] };
  const labels = (run: { asked: { label: string }[] }) => run.asked.map((call) => call.label);

  it("patches the feature that owns the named task, once for what two walks saw", async () => {
    const run = await reviewed([{ findings: [FINDING] }, { findings: [FINDING] }, { findings: [] }, { findings: [] }], two);
    expect(labels(run).filter((label) => label.endsWith("repair"))).toEqual(["F-Loans · walk repair"]);
    const gaps = JSON.parse(run.asked.find((call) => call.label.endsWith("repair"))!.text.replaceAll("&quot;", '"').replace(/^[^{]*/, "").replace(/[^}]*$/, "")) as { gaps: unknown[] };
    expect(gaps.gaps).toHaveLength(1);
    expect(run.record).toMatchObject({ repaired: 1, open: [] });
  });

  it("gives what only the app's wiring can do to FI-APP, and says one line", async () => {
    const app = { ...FINDING, section: "FI-APP", problem: "No step reads the owner's cookie.", change: "Read it in the app entry." };
    const run = await reviewed([{ findings: [app] }]);
    expect(labels(run)).toEqual(["F-Loans · walk-through"]);
    expect(run.fixes["FI-APP"]).toEqual(["No step reads the owner's cookie. Read it in the app entry."]);
    expect(run.seen).toHaveLength(1);
    expect(reviewNotes({ tasks: run.record })[0]).toContain("written into the task that has to solve it");
  });

  it("repairs weak findings in the same patch, and weak ones alone only when two parts disagree", async () => {
    const weak = { ...FINDING, case: "REQ-lend", severity: "weak", problem: "The limit is 20 in the check but 30 in the message." };
    const both = await reviewed([{ findings: [FINDING, weak] }, { findings: [] }]);
    expect(labels(both).filter((label) => label.endsWith("repair"))).toHaveLength(1);
    expect(both.asked[1]!.text).toContain("30 in the message");
    const alone = await reviewed([{ findings: [weak] }, { findings: [] }]);
    expect(labels(alone)).toContain("F-Loans · walk repair");
    const plain = await reviewed([{ findings: [{ ...weak, problem: "The name is short." }] }]);
    expect(labels(plain)).toEqual(["F-Loans · walk-through"]);
  });

  it("goes another round while blockers get fewer, and stops when they do not", async () => {
    const second = { ...FINDING, section: "loans-done", problem: "Nothing joins the parts.", change: "Join them." };
    const better = await reviewed([{ findings: [FINDING, second] }, { findings: [second] }, { findings: [second] }]);
    expect(labels(better).filter((label) => label.endsWith("repair"))).toHaveLength(2);
    expect(better.record.open).toHaveLength(1);
    expect(fixesForWorker({ getMeta: () => JSON.stringify(better.fixes) } as never, "loans-done")).toContain("## Solve this here\n- Nothing joins the parts. Join them.");
  });

  const blocker = (section: string, problem: string, change: string) => ({ ...FINDING, section, problem, change });
  const A = blocker("loan-form", "The form and the server call the tool by different names.", "Send toolId.");
  const B = blocker("loans-done", "Nothing joins the parts.", "Join them.");
  const C = blocker("loan-form", "A second loan of the same drill is accepted.", "Refuse it with 409.");
  const patches = (count: number) => Array.from({ length: count }, (_, n) => ({ addTasks: [], changeTasks: [{ id: "loan-form", goal: `Send toolId to POST /api/loans, round ${String(n)}.` }], removeTaskIds: [], reasons: ["x"] }));
  const repairs = (run: { asked: { label: string }[] }) => run.asked.filter((call) => call.label.endsWith("repair")).length;

  it("goes on while old blockers are gone, even when new ones come up, and counts what is gone", async () => {
    const run = await reviewed([{ findings: [A] }, { findings: [B] }, { findings: [C] }, { findings: [] }], { patches: patches(3) });
    expect(repairs(run)).toBe(3);
    expect(run.record).toMatchObject({ repaired: 3, open: [] });
  });

  it("pays for a later round only where a case still stops: a blemish in another feature is said, not patched again", async () => {
    const blemish = { ...blocker("returns-form", "The page says Return, but the case says Give back.", "Say Give back."), severity: "weak" };
    const run = await reviewed([{ findings: [A, B] }, { findings: [blemish] }, { findings: [B] }, { findings: [blemish] }, { findings: [] }], { features: ["F-Loans", "F-Returns"] });
    expect(labels(run).filter((label) => label.endsWith("repair"))).toEqual(["F-Loans · walk repair", "F-Returns · walk repair", "F-Loans · walk repair"]);
    expect(run.record).toMatchObject({ repaired: 2, open: [expect.objectContaining({ problem: blemish.problem })] });
  });

  it("repairs several features side by side, and a page two of them add is built once", async () => {
    const blockers = [{ findings: [A] }, { findings: [blocker("returns-form", "No page shows the loan.", "Add the page.")] }];
    const run = await reviewed([...blockers, { findings: [] }, { findings: [] }], { features: ["F-Loans", "F-Returns"] });
    expect(run.mostAtOnce).toBe(2);
    expect(run.record).toMatchObject({ repaired: 2, open: [] });

    const page = (id: string, file: string) => ({ addTasks: [task(id, "Show one loan.", { writeScope: [file], files: [file], exports: ["LoanPage"] })], changeTasks: [], removeTaskIds: [], reasons: ["page"] });
    const same = await reviewed([...blockers, { findings: [] }, { findings: [] }], { features: ["F-Loans", "F-Returns"], patches: [page("loan-page", "src/loans/page.ts"), page("return-page", "src/returns/page.ts"), patchFor("F-Returns")] });
    expect(repairs(same)).toBe(3);
    expect(same.asked.filter((call) => call.label.endsWith("repair"))[2]!.text).toContain("LoanPage is already built by the task loan-page");
    expect(same.record).toMatchObject({ repaired: 2, open: [] });
  });

  it("does not ask again when the planner says there is nothing the tasks can change", async () => {
    const run = await reviewed([{ findings: [A] }], { patch: { addTasks: [], changeTasks: [], removeTaskIds: [], reasons: ["The owner has to choose the words."] } });
    expect(repairs(run)).toBe(1);
    expect(run.record).toMatchObject({ repaired: 0, open: [expect.objectContaining({ problem: A.problem })] });
  });

  it("stops when a blocker that was gone comes back", async () => {
    const run = await reviewed([{ findings: [A] }, { findings: [B] }, { findings: [A] }, { findings: [] }], { patches: patches(3) });
    expect(repairs(run)).toBe(2);
    expect(run.record).toMatchObject({ repaired: 1, open: [expect.objectContaining({ problem: A.problem })] });
  });

  it("tells a fault once that several walks word differently", async () => {
    const signs = [
      blocker("loan-form", "Setup only stores the password, so no signed-in cookie is set, and the session call that follows answers signedIn false.", "In handleOwnerSetup, when the password is saved and fromThisComputer is true, also create a sign-in id and return the signed cookie in the 201 answer, as the sign-in call does."),
      blocker("loan-form", "Setup only stores the password and does not sign the owner in, so the owner pages send the browser back to the sign-in page.", "In handleOwnerSetup, when the password is saved from this computer, also sign the owner in and return the signed cookie in the 201 answer."),
    ];
    const run = await reviewed([{ findings: signs }], { patch: "not a patch" });
    expect(run.record.open).toHaveLength(1);
  });

  it("changes the steps of a journey, and refuses steps that cannot be run", async () => {
    const journey = [{ do: "goto", path: "/loans" }, { do: "expectText", text: "Loans" }];
    const patch = { addTasks: [], changeTasks: [], removeTaskIds: [], reasons: ["the click was missing"], journey };
    const run = await reviewed([{ findings: [A] }, { findings: [] }], { patch });
    expect(run.feature.featurePlan.journey).toEqual(journey);
    expect(run.record).toMatchObject({ repaired: 1, open: [] });
    expect(run.asked[1]!.text).toContain("journey");

    const bad = await reviewed([{ findings: [A] }], { patch: { ...patch, journey: [{ do: "dance" }] } });
    expect(bad.feature.featurePlan.journey).toEqual([]);
    expect(bad.record.refused!.join(" ")).toContain("journey");
  });
});

describe("what code finds contradicting itself in the finished plan", () => {
  const found = {
    check: "c", trust: "block", place: "loan-form, check lend", sides: ["The example is expected to succeed", "it has no toolId"], change: "Send toolId.",
    plain: "A test sends incomplete data and expects it to work.", part: { kind: "feature", featureId: "F-Loans", taskId: "loan-form" },
  };
  /** The check as it would answer for the plan in hand: silent once the patch is in. */
  const untilPatched = (goals: readonly string[]) => (goals.some((goal) => goal.includes("toolId")) ? [] : [found]);
  const labels = (run: { asked: { label: string }[] }) => run.asked.map((call) => call.label);

  it("is patched with the finding as its reason, and judged by the check, not by a second walk", async () => {
    const run = await reviewed([{ findings: [] }], { findings: untilPatched });
    expect(labels(run)).toEqual(["F-Loans · walk-through", "F-Loans · walk repair"]);
    expect(run.asked[1]!.text).toContain("it has no toolId");
    expect(run.result.planId).toContain("toolId");
    expect(run.record.open).toEqual([]);
    expect(run.consistency).toEqual([]);
  });

  it("is patched once only, and what stays open is told in plain words and written into the task", async () => {
    const run = await reviewed([{ findings: [] }], { findings: () => [found] });
    expect(labels(run).filter((label) => label.endsWith("repair"))).toHaveLength(1);
    expect(run.consistency).toEqual([found.plain]);
    expect(run.fixes["loan-form"]![0]).toContain("it has no toolId");
  });

  it("starts no repair for a warning, or for what only EF's own code or the owner can change", async () => {
    const others = [{ ...found, trust: "warn" }, { ...found, plain: "EF writes two test tools.", part: { kind: "ef" } }];
    const run = await reviewed([{ findings: [] }], { findings: () => others });
    expect(labels(run)).toEqual(["F-Loans · walk-through"]);
    expect(run.consistency).toEqual([]);
  });

  it("gives a doubt to the walk to judge, and repairs it only when the walk reports it", async () => {
    const doubt = { ...found, trust: "warn" };
    const harmless = await reviewed([{ findings: [] }], { findings: () => [doubt] });
    expect(harmless.asked[0]!.text).toContain("maybe_wrong");
    expect(harmless.asked[0]!.text).toContain("it has no toolId");
    expect(labels(harmless)).toEqual(["F-Loans · walk-through"]);
    const real = await reviewed([{ findings: [FINDING] }, { findings: [] }], { findings: () => [doubt] });
    expect(labels(real)).toContain("F-Loans · walk repair");
    const none = await reviewed([{ findings: [] }], { findings: () => [] });
    expect(none.asked[0]!.text).not.toContain("maybe_wrong");
  });

  it("says that the plan was not checked, rather than that nothing was found", async () => {
    const run = await reviewed([{ findings: [] }], { findings: () => null });
    expect(run.consistency).toEqual(["The plan was not checked for contradictions."]);
    const broken = await reviewed([{ findings: [] }], { findings: () => { throw new Error("no"); } });
    expect(broken.consistency).toEqual(["The plan was not checked for contradictions."]);
  });

  it("still says what is open when no model is set up", async () => {
    const run = await reviewed([], { configured: false, findings: () => [found] });
    expect(run.asked).toEqual([]);
    expect(run.consistency).toEqual([found.plain]);
  });
});

describe("the walk before the task texts are written", () => {
  const early = async (walks: unknown[], check: (goal: string) => string | null = () => null) => {
    const asked: { label: string; text: string }[] = [];
    const gateway = {
      routingSummary: () => ({ configured: true }),
      adapterForRole: () => ({
        completeJson: async (call: { activityLabel: string; messages: { text: string }[] }) => {
          asked.push({ label: call.activityLabel, text: call.messages[0]!.text });
          return { parsed: call.activityLabel.endsWith("repair") ? patchFor("F-Loans") : walks.shift() };
        },
      }),
    } as unknown as ModelGateway;
    const completedFeatures = { "F-Loans": { completedAt: 1, featurePlan: planFor("F-Loans"), sealReceipt: {}, workerBriefs: [] } } as never;
    const goal = (): string => (completedFeatures as Record<string, CompletedFeature>)["F-Loans"]!.featurePlan.tasks[0]!.goal;
    const kept: string[] = [];
    const changed = await reviewBeforeTexts({
      gateway,
      stateDb: { writer: { all: () => [] }, getMeta: () => null, setMeta: () => { throw new Error("the first walk records nothing"); } } as never,
      completedFeatures,
      requirements: [{ id: "REQ-lend", featureId: "F-Loans", title: "Lend", ears: "When a tool is lent, the app shall keep the loan.", oracleSketch: "" }],
      contracts: [],
      keep: () => void kept.push(goal()),
      check: async () => check(goal()),
    });
    return { asked, changed, goal: goal(), kept };
  };

  it("repairs a hole once and leaves the judging to the walk through the written tasks", async () => {
    const run = await early([{ findings: [FINDING] }]);
    expect(run.asked.map((call) => call.label)).toEqual(["F-Loans · first walk-through", "F-Loans · walk repair"]);
    expect(run.asked[0]!.text).toContain('"texts_written":false');
    expect(run.changed).toBe(1);
    expect(run.goal).toBe("Send toolId to POST /api/loans.");
  });

  it("asks once and changes nothing when the walk works, or only finds a blemish", async () => {
    for (const findings of [[], [{ ...FINDING, problem: "The button has no colour.", severity: "weak" }]]) {
      const run = await early([{ findings }]);
      expect(run.asked).toHaveLength(1);
      expect(run.changed).toBe(0);
    }
  });

  it("shows what the other features build, and refuses a page that is built there", async () => {
    const other = planFor("F-List");
    const list = { ...other, featureId: "F-List", tasks: [{ ...other.tasks[0]!, id: "list-page", goal: "The list of tools at /.", files: ["src/features/list/ui/list-page.tsx"], exports: ["ToolListPage"] }] };
    const texts: string[] = [];
    const again = { ...patchFor("F-Loans"), addTasks: [{ id: "list-again", goal: "The list of tools at /.", files: ["src/features/loans/ui/tool-list.tsx"], writeScope: ["src/features/loans/ui/tool-list.tsx"], touches: ["route"], requirementIds: ["REQ-lend"], dependsOn: [], level: "Mid", behaviors: ["shows the tools"], exports: ["ToolListPage"], checks: [] }] };
    const gateway = {
      routingSummary: () => ({ configured: true }),
      adapterForRole: () => ({
        completeJson: async (call: { activityLabel: string; messages: { text: string }[] }) => {
          texts.push(call.messages[0]!.text);
          return { parsed: call.activityLabel.endsWith("repair") ? again : call.activityLabel.startsWith("F-Loans") ? { findings: [FINDING] } : { findings: [] } };
        },
      }),
    } as unknown as ModelGateway;
    const refused: string[] = [];
    const changed = await reviewBeforeTexts({
      gateway,
      stateDb: { writer: { all: () => [] }, getMeta: () => null } as never,
      completedFeatures: Object.fromEntries([["F-Loans", planFor("F-Loans")], ["F-List", list]].map(([id, featurePlan]) => [id, { completedAt: 1, featurePlan, sealReceipt: {}, workerBriefs: [] }])) as never,
      requirements: [{ id: "REQ-lend", featureId: "F-Loans", title: "Lend", ears: "When a tool is lent, the app shall keep the loan.", oracleSketch: "" }],
      contracts: [],
      keep: () => undefined,
      check: async () => null,
      log: (_event, data) => void refused.push(String(data.why)),
    });
    expect(texts[0]).toContain('"builds":"The list of tools at /."');
    // Both walks open with the same list of the whole app, and the repair too: that part comes from the provider's cache.
    const shared = texts[0]!.slice(texts[0]!.indexOf("{"), texts[0]!.lastIndexOf('],"feature":'));
    expect(shared).toContain("list-page");
    expect(texts[1]).toContain(shared);
    expect(texts[2]!.startsWith(shared)).toBe(true);
    expect(texts[2]!.indexOf('"gaps":')).toBeGreaterThan(texts[2]!.indexOf('"journey":'));
    expect(changed).toBe(0);
    expect(refused.join(" ")).toContain("ToolListPage is already built by the task list-page of F-List");
  });

  it("keeps the plan as it was when the checks refuse the repair", async () => {
    const run = await early([{ findings: [FINDING] }], (goal) => (goal.includes("toolId") ? "traceability_gate_failed: no" : null));
    expect(run.changed).toBe(0);
    expect(run.goal).toBe(form.goal);
    expect(run.kept.at(-1)).toBe(form.goal);
  });
});
