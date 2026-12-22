// covers: AREA-PLUGIN — the chat shows a field's description, so every card's question has to be in it
import { describe, expect, it } from "vitest";
import { EfChatActions } from "../src/server/chat-actions.js";
import { PlanForms } from "../src/server/forms.js";
import type { HarnessdClient } from "../src/server/harnessd/client.js";
import { splitOptionText } from "../src/server/question-bridge.js";
import { asQuestionForm, shownText } from "../src/server/question-form.js";
import { starterFields } from "../src/server/starter.js";

type Card = { metadata: Record<string, unknown>; fields: Array<{ title: string; description: string }> };

/** What the app and the terminal draw for a field (question-machine.ts and form.tsx use the same rule). */
const drawn = (field: { title?: string; description?: string }): string => field.description ?? field.title ?? "";

describe("card text", () => {
  it("joins the title and the description without repeating the title", () => {
    expect(shownText("Undo Dark mode?", "This removes 3 files.")).toBe("Undo Dark mode? This removes 3 files.");
    expect(shownText("Builds are parked for budget", "$5.00 spent.")).toBe("Builds are parked for budget. $5.00 spent.");
    expect(shownText("Plan ready: 3 tasks.", "Plan ready: 3 tasks. Press Start build.")).toBe("Plan ready: 3 tasks. Press Start build.");
    expect(shownText("Approve these steps?", "1. push\n2. open")).toBe("Approve these steps?\n\n1. push\n2. open");
  });

  it("shows each of the starter's questions, not the same hint five times", () => {
    const card = asQuestionForm({ metadata: { kind: "ef.starter" }, fields: starterFields() }) as Card;
    const shown = card.fields.map(drawn);
    for (const [index, field] of starterFields().entries()) expect(shown[index]).toContain(field.title);
    expect(new Set(shown).size).toBe(shown.length);
    expect(card.metadata).toEqual({ kind: "question", ef: "ef.starter" });
  });

  it("says why planning stopped on the retry card", async () => {
    const cards: Card[] = [];
    const forms = new PlanForms(
      {} as HarnessdClient,
      { create: async (input: Record<string, unknown>) => (cards.push(asQuestionForm(input) as Card), { id: "form-1" }) },
      async () => undefined,
      () => undefined,
      { openSettings: () => undefined },
    );
    await forms.offerRetry("ses-1", 1, "The model did not answer in time.");
    expect(drawn(cards[0]!.fields[0]!)).toContain("The model did not answer in time.");
  });

  it("asks the question on the revert card", async () => {
    const cards: Card[] = [];
    const sessionApi = { form: { create: async (input: Card) => (cards.push(input), { id: "form-1" }) } };
    const actions = new EfChatActions({} as HarnessdClient, {} as never, sessionApi as never, () => undefined);
    await actions.offerRevertForm("ses-1");
    expect(drawn(cards[0]!.fields[0]!)).toContain("Revert the EF feature changes too?");
    expect(cards[0]!.metadata).toEqual({ kind: "question", ef: "ef.revert" });
  });
});

describe("an option with its consequence in brackets", () => {
  it("shows a short label and says the rest once underneath", () => {
    expect(splitOptionText("Something else (Discovery asks you to describe the path in your own words.)")).toEqual({
      label: "Something else",
      description: "Discovery asks you to describe the path in your own words.",
    });
    expect(splitOptionText("A known group (owners or team)")).toEqual({ label: "A known group (owners or team)", description: "" });
  });
});
