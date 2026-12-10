import { describe, expect, it } from "vitest";
import type { HarnessdClient } from "../src/server/harnessd/client.js";
import { PlanForms } from "../src/server/forms.js";
import { createRpcHandlers } from "../src/server/rpc-handlers.js";

// B8.1: one Resume click, one plan form. A click while the form is open (or still posting) posts nothing and says where it is.

const PLAN_GET = {
  planPreview: { available: true, approved: false, taskCount: 3, preset: "mvp" },
  plan: { planId: "plan-1", status: "plan_preview" },
};

function fixture() {
  const created: Array<{ sessionID: string }> = [];
  const logs: string[] = [];
  const client = {
    connected: true,
    call: async (method: string) => {
      if (method === "plan.get") return PLAN_GET;
      return {};
    },
  } as unknown as HarnessdClient;
  const forms = new PlanForms(
    client,
    {
      create: async (input: { sessionID: string }) => {
        created.push({ sessionID: input.sessionID });
        // Let a second click arrive while this post is still in flight.
        await new Promise((resolve) => setTimeout(resolve, 5));
        return { id: `form-${created.length}` };
      },
    } as never,
    async () => undefined,
    (event) => logs.push(event),
    { openSettings: () => undefined },
  );
  return { forms, created, logs };
}

describe("Resume posts one plan form per session (B8.1)", () => {
  it("a second click while the form is open posts nothing and points at the first form", async () => {
    const { forms, created } = fixture();
    const first = await forms.showPlan("ses-1");
    const second = await forms.showPlan("ses-1");
    expect(created).toHaveLength(1);
    expect(first).toEqual({ formID: "form-1", shown: "posted" });
    expect(second).toEqual({ formID: "form-1", shown: "already" });
  });

  it("two clicks that land while the form is still posting share one post", async () => {
    const { forms, created } = fixture();
    const [a, b] = await Promise.all([forms.showPlan("ses-1"), forms.showPlan("ses-1")]);
    expect(created).toHaveLength(1);
    expect(a?.formID).toBe("form-1");
    expect(b?.formID).toBe("form-1");
    expect([a?.shown, b?.shown].sort()).toEqual(["already", "posted"]);
  });

  it("another session gets its own form", async () => {
    const { forms, created } = fixture();
    await forms.showPlan("ses-1");
    const other = await forms.showPlan("ses-2");
    expect(created.map((c) => c.sessionID)).toEqual(["ses-1", "ses-2"]);
    expect(other?.shown).toBe("posted");
  });

  it("a plan that is not available posts nothing and reports it could not be shown", async () => {
    const client = {
      connected: true,
      call: async () => ({ planPreview: { available: false, approved: false }, plan: {} }),
    } as unknown as HarnessdClient;
    const created: unknown[] = [];
    const forms = new PlanForms(
      client,
      { create: async (input: unknown) => (created.push(input), { id: "x" }) } as never,
      async () => undefined,
      () => undefined,
      { openSettings: () => undefined },
    );
    await expect(forms.showPlan("ses-1")).resolves.toBeUndefined();
    expect(created).toHaveLength(0);
  });

  it("the Resume RPC answers alreadyShown on the repeat click, and does not post a second form", async () => {
    const { forms, created } = fixture();
    const handlers = createRpcHandlers({
      client: { connected: true, sequence: 1, call: async () => ({}), on: () => undefined, off: () => undefined },
      projects: { projectId: "p1", project: null, lookup: async () => undefined, hasSession: () => false, noteSession: () => undefined },
      directory: "/repo",
      log: () => undefined,
      backend: () => ({ state: "ready", attempt: 1, maxAutoAttempts: 8, reason: null, code: null, nextRetryAt: null, autoRetry: true }),
      retryBackend: async () => ({ state: "ready" }),
      discovery: { controls: async () => null },
      chatTarget: undefined,
      ensureProject: async () => undefined,
      onSessionOpen: async () => undefined,
      onChanged: () => undefined,
      planningStopped: () => false,
      emitOpenPanel: async () => undefined,
      showPlan: (sessionID: string) => forms.showPlan(sessionID),
    } as never);

    const first = (await handlers.retryRun({ sessionID: "ses-1", showPlan: true })) as { alreadyShown: boolean };
    const second = (await handlers.retryRun({ sessionID: "ses-1", showPlan: true })) as { alreadyShown: boolean };
    expect(created).toHaveLength(1);
    expect(first.alreadyShown).toBe(false);
    expect(second.alreadyShown).toBe(true);
  });
});
