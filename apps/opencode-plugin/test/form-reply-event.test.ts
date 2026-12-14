// covers: AREA-PLUGIN — a card answer in the shape OpenCode really sends reaches every card router
import { describe, expect, it } from "vitest";
import { ActionForms } from "../src/server/action-forms.js";
import { EfChatActions, UNDO_FEATURE_OPTION } from "../src/server/chat-actions.js";
import { PlanForms, WAIT_FOR_RESET } from "../src/server/forms.js";
import type { HarnessdClient } from "../src/server/harnessd/client.js";

/**
 * Copied from a real `form.replied` captured from the EF app's OpenCode (ids shortened). The outer `id` is the event's
 * own; the form's id is `data.id`. Reading the outer one matched no open card, so no button ever did anything.
 */
function realReply(formID: string, decision: string) {
  return {
    id: "evt_26f9b59ff001",
    created: 1797168781823,
    type: "form.replied",
    location: { directory: "C:/work/desk" },
    data: { id: formID, sessionID: "ses-1", answer: { decision } },
  };
}

const noop = (): void => undefined;

describe("a real card answer", () => {
  it("runs a one-off action card's handler", async () => {
    const forms = new ActionForms({ create: async () => ({ id: "frm-1" }) }, noop, async () => undefined);
    const got: string[] = [];
    await forms.open({ sessionID: "ses-1", title: "t", metadata: {}, fields: [] }, async (reply) => void got.push(`${reply.formID}:${reply.decision}`));
    expect(await forms.onOpenCodeEvent(realReply("frm-1", "Start a new project"))).toBe(true);
    expect(got).toEqual(["frm-1:Start a new project"]);
  });

  it("reaches a plan card", async () => {
    const seen: string[] = [];
    const forms = new PlanForms(
      { call: async () => ({}) } as unknown as HarnessdClient,
      { create: async () => ({ id: "frm-2" }) },
      async () => undefined,
      (kind, data) => void (kind === "form.plan_replied" && seen.push(String((data as { decision?: unknown }).decision))),
      { openSettings: noop },
    );
    await forms.offerPark("ses-1", { reason: "project_budget", usdSpent: 10, usdLimit: 10, projectId: "proj-a" });
    await forms.onOpenCodeEvent(realReply("frm-2", WAIT_FOR_RESET));
    expect(seen).toEqual([WAIT_FOR_RESET]);
  });

  it("reaches a chat action card", async () => {
    const calls: string[] = [];
    const actions = new EfChatActions(
      { call: async (method: string) => (calls.push(method), {}) } as unknown as HarnessdClient,
      { projectId: "proj-a", hasSession: () => true } as never,
      { form: { create: async () => ({ id: "frm-3" }) } } as never,
      noop,
    );
    await actions.onHostEvent({ type: "session.reverted", data: { sessionID: "ses-1", featureId: "feat-1" } });
    await actions.onHostEvent(realReply("frm-3", UNDO_FEATURE_OPTION));
    expect(calls).toContain("undo.execute");
  });
});
