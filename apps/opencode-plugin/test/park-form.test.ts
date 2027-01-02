import { describe, expect, it } from "vitest";
import type { HarnessdClient } from "../src/server/harnessd/client.js";
import { ADD_BUDGET, BUDGET_AMOUNT_OPTIONS, parseUsdAmount, PlanForms, SWITCH_MODEL, WAIT_FOR_RESET } from "../src/server/forms.js";

/**
 * The budget park form (P1.1.2 / checklist D12): one native form per park, three choices, an amount the user picks or
 * types, and each choice a real harnessd call. The harnessd client is a named double (`FakeHarnessdClient`): it records
 * calls and answers from a table. The daemon side of these calls is covered by apps/daemon/tests/models/budget-status.test.ts
 * and apps/daemon/tests/durable/many-projects.test.ts (build.pauseProject).
 */

interface Call {
  readonly method: string;
  readonly params: Record<string, unknown>;
}

function FakeHarnessdClient(answers: Record<string, unknown>): { client: HarnessdClient; calls: Call[] } {
  const calls: Call[] = [];
  const client = {
    call: async (method: string, params: Record<string, unknown> = {}) => {
      calls.push({ method, params });
      return answers[method] ?? {};
    },
  };
  return { client: client as unknown as HarnessdClient, calls };
}

function setup(answers: Record<string, unknown>) {
  const { client, calls } = FakeHarnessdClient(answers);
  const created: Array<Record<string, unknown>> = [];
  const says: Array<{ sessionID: string; text: string }> = [];
  let opened = 0;
  const forms = new PlanForms(
    client,
    {
      create: async (input) => {
        created.push(input);
        return { id: `form-${String(created.length)}` };
      },
    },
    async (sessionID, text) => {
      says.push({ sessionID, text });
    },
    () => undefined,
    { openSettings: () => (opened += 1) },
  );
  return { forms, calls, created, says, opened: () => opened };
}

const PARK = { reason: "project_budget" as const, usdSpent: 10, usdLimit: 10, projectId: "proj-a" };
const DAILY_PARK = { reason: "daily_spend" as const, usdSpent: 20, usdLimit: null, projectId: "proj-a" };

function reply(decision: string, amount?: unknown) {
  return { type: "form.replied", formID: "form-1", answer: amount === undefined ? { decision } : { decision, amount } };
}

describe("parseUsdAmount", () => {
  it("accepts a positive amount with at most two decimals, and returns micro-USD", () => {
    expect(parseUsdAmount("20")).toBe(20_000_000);
    expect(parseUsdAmount("$20")).toBe(20_000_000);
    expect(parseUsdAmount(" 12.50 ")).toBe(12_500_000);
    expect(parseUsdAmount("12.5")).toBe(12_500_000);
    expect(parseUsdAmount("1,000")).toBe(1_000_000_000);
    expect(parseUsdAmount(5)).toBe(5_000_000);
    expect(parseUsdAmount("0.01")).toBe(10_000);
  });

  it("refuses zero, negatives, more than two decimals, non-numbers, and amounts above the guard", () => {
    for (const bad of ["0", "0.00", "-5", "1.005", "abc", "", "  ", "1e3", "Infinity", "NaN", "$", "12.", ".5", "1000001", undefined, null, {}]) {
      expect(parseUsdAmount(bad), JSON.stringify(bad)).toBeNull();
    }
  });
});

describe("budget park form", () => {
  it("offers Add budget, Switch model and Wait for reset, defaulting to Wait for reset, plus an amount field", async () => {
    const { forms, created } = setup({});
    await forms.offerPark("s1", PARK);
    expect(created).toHaveLength(1);
    const [decision, amount] = created[0]?.fields as Array<Record<string, unknown>>;
    const labels = (decision?.options as Array<{ label: string }>).map((option) => option.label);
    expect(labels).toEqual([ADD_BUDGET, SWITCH_MODEL, WAIT_FOR_RESET]);
    expect(decision?.default).toBe(WAIT_FOR_RESET);
    expect(amount?.key).toBe("amount");
    expect(amount?.custom).toBe(true);
    expect((amount?.options as Array<{ value: string }>).map((option) => option.value)).toEqual([...BUDGET_AMOUNT_OPTIONS]);
    expect(created[0]?.title).toBe("Parked: budget");
  });

  it("is not shown twice for the same park, and is offered again only after the budget is unparked", async () => {
    const { forms, created } = setup({});
    await forms.offerPark("s1", PARK);
    await forms.offerPark("s1", PARK);
    await forms.offerPark("s1", PARK);
    expect(created).toHaveLength(1);
    forms.clearPark("s1");
    await forms.offerPark("s1", PARK);
    expect(created).toHaveLength(2);
  });

  it("keeps one form per session, so two sessions of one project each get their own", async () => {
    const { forms, created } = setup({});
    await forms.offerPark("s1", PARK);
    await forms.offerPark("s2", PARK);
    expect(created).toHaveLength(2);
  });

  it("Add budget raises the project cap by the chosen amount through budget.setCap", async () => {
    const { forms, calls, says } = setup({ "budget.status": { capMicroUsd: 10_000_000, parkedReason: "project_budget" } });
    await forms.offerPark("s1", PARK);
    await forms.onOpenCodeEvent(reply(ADD_BUDGET, "20"));
    expect(calls.map((call) => call.method)).toEqual(["budget.status", "budget.setCap"]);
    expect(calls[1]?.params).toEqual({ capMicroUsd: 30_000_000 });
    expect(says.at(-1)?.text).toBe("Budget raised from $10.00 to $30.00. Say /build to continue the build, or /retry if the plan had stopped.");
  });

  it("Add budget takes a custom amount with cents", async () => {
    const { forms, calls } = setup({ "budget.status": { capMicroUsd: 10_000_000, parkedReason: "project_budget" } });
    await forms.offerPark("s1", PARK);
    await forms.onOpenCodeEvent(reply(ADD_BUDGET, "12.50"));
    expect(calls[1]).toEqual({ method: "budget.setCap", params: { capMicroUsd: 22_500_000 } });
  });

  it("Add budget with an invalid amount changes nothing and says why", async () => {
    for (const bad of ["0", "-5", "1.005", "lots"]) {
      const { forms, calls, says } = setup({ "budget.status": { capMicroUsd: 10_000_000, parkedReason: "project_budget" } });
      await forms.offerPark("s1", PARK);
      await forms.onOpenCodeEvent(reply(ADD_BUDGET, bad));
      expect(calls.map((call) => call.method), bad).toEqual([]);
      expect(says.at(-1)?.text, bad).toContain("Enter a positive amount");
    }
  });

  it("Add budget says so, and sets nothing, when the project has no limit", async () => {
    const { forms, calls, says } = setup({ "budget.status": { capMicroUsd: 0 } });
    await forms.offerPark("s1", PARK);
    await forms.onOpenCodeEvent(reply(ADD_BUDGET, "5"));
    expect(calls.map((call) => call.method)).toEqual(["budget.status"]);
    expect(says.at(-1)?.text).toContain("no budget limit");
  });

  it("Add budget on a daily park raises the daily cap, not the project cap", async () => {
    const { forms, calls, says } = setup({
      "budget.status": { capMicroUsd: 10_000_000, parkedReason: "daily_spend", dailyCapMicroUsd: 10_000_000 },
    });
    await forms.offerPark("s1", DAILY_PARK);
    await forms.onOpenCodeEvent(reply(ADD_BUDGET, "50"));
    expect(calls.map((call) => call.method)).toEqual(["budget.status", "budget.setDailyCap"]);
    expect(calls[1]?.params).toEqual({ capMicroUsd: 60_000_000 });
    expect(says.at(-1)?.text).toBe("Daily spend cap raised from $10.00 to $60.00. Say /build to continue the build, or /retry if the plan had stopped.");
  });

  it("Add budget on a daily park says so when there is no daily cap to raise", async () => {
    const { forms, calls, says } = setup({ "budget.status": { capMicroUsd: 10_000_000, parkedReason: "daily_spend", dailyCapMicroUsd: 0 } });
    await forms.offerPark("s1", DAILY_PARK);
    await forms.onOpenCodeEvent(reply(ADD_BUDGET, "5"));
    expect(calls.map((call) => call.method)).toEqual(["budget.status"]);
    expect(says.at(-1)?.text).toContain("no daily spend cap");
  });

  it("Switch model reads the current team from harnessd, opens the EF settings page and says where to choose", async () => {
    const { forms, calls, says, opened } = setup({ "models.roles.get": { roles: { worker: "deepseek-v4-flash", planner: "deepseek-v4-pro" } } });
    await forms.offerPark("s1", PARK);
    await forms.onOpenCodeEvent(reply(SWITCH_MODEL));
    expect(calls.map((call) => call.method)).toEqual(["models.roles.get"]);
    expect(opened()).toBe(1);
    expect(says.at(-1)?.text).toContain("Current team: worker deepseek-v4-flash, planner deepseek-v4-pro.");
    expect(says.at(-1)?.text).toContain("under System, Models & Budget");
  });

  it("Switch model says so when no role has a model yet", async () => {
    const { forms, says } = setup({ "models.roles.get": { roles: {} } });
    await forms.offerPark("s1", PARK);
    await forms.onOpenCodeEvent(reply(SWITCH_MODEL));
    expect(says.at(-1)?.text).toContain("No role has a model chosen yet.");
  });

  it("Wait for reset pauses only this project through build.pauseProject, never build.pauseAll", async () => {
    const { forms, calls, says } = setup({
      "budget.status": { resetsAt: "2026-12-08T00:00:00.000Z", parkedReason: "daily_spend" },
    });
    await forms.offerPark("s1", DAILY_PARK);
    await forms.onOpenCodeEvent(reply(WAIT_FOR_RESET));
    expect(calls.map((call) => call.method)).toEqual(["build.pauseProject", "budget.status"]);
    expect(calls[0]?.params).toEqual({ projectId: "proj-a" });
    expect(says.at(-1)?.text).toContain("Builds in this project are paused");
    expect(says.at(-1)?.text).toContain("Other projects keep building");
    expect(says.at(-1)?.text).toContain("2026-12-08T00:00:00.000Z");
    expect(says.at(-1)?.text).toContain("Say /resume");
  });

  it("Wait for reset tells the person a project budget does not reset by itself", async () => {
    const { forms, says } = setup({ "budget.status": { resetsAt: null, parkedReason: "project_budget" } });
    await forms.offerPark("s1", PARK);
    await forms.onOpenCodeEvent(reply(WAIT_FOR_RESET));
    expect(says.at(-1)?.text).toContain("no automatic reset");
  });

  it("Wait for reset pauses nothing when the project is unknown, and says so", async () => {
    const { forms, calls, says } = setup({});
    await forms.offerPark("s1", { ...PARK, projectId: null });
    await forms.onOpenCodeEvent(reply(WAIT_FOR_RESET));
    expect(calls.map((call) => call.method)).toEqual([]);
    expect(says.at(-1)?.text).toContain("nothing changed");
  });
});
