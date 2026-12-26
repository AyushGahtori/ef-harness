// covers: AREA-DISCOVERY — somebody who writes German is not asked in English
import type { DiscoveryQuestionItem } from "@ef-harness/shared-contracts";
import { describe, expect, it } from "vitest";
import { inOwnerLanguage } from "../../src/discovery/owner-language.js";

const item = (text: string, labels: string[]): DiscoveryQuestionItem =>
  ({ decisionId: "d", questionId: "Q", criterionId: "auth.needed", text, status: "open", options: labels.map((label, index) => ({ id: `o${String(index)}`, label, recommended: index === 0 })), optionsVersion: 1, rephrased: false, offerDefaultOrDefer: false, mustAsk: true }) as DiscoveryQuestionItem;
const CARD = [item("Do people need to sign in?", ["A password", "No sign-in"]), item("Wer darf reservieren?", ["Mitglieder"])];
const german = [{ author: "developer" as const, text: "Eine App für unseren Verein, mit Geräten und Mitgliedern." }];

function setup(answer: (texts: string[]) => unknown) {
  const meta = new Map<string, string>();
  const calls: string[][] = [];
  const gateway = {
    adapterForRole: () => ({
      completeJson: async (call: { messages: { text: string }[] }) => {
        const { texts } = JSON.parse(call.messages[0]!.text) as { texts: string[] };
        calls.push(texts);
        return { parsed: answer(texts) };
      },
    }),
  } as never;
  const db = { getMeta: (key: string) => meta.get(key) ?? null, setMeta: (key: string, value: string) => void meta.set(key, value) };
  return { calls, ask: (turns = german) => inOwnerLanguage(db, gateway, turns, CARD) };
}

describe("a question card for somebody who writes another language", () => {
  it("is put into it once, with every id as it was", async () => {
    const { calls, ask } = setup((texts) => ({ texts: texts.map((text) => (text === "A password" ? "Ein Passwort" : text)) }));
    const card = await ask();
    expect(card[0]!.options).toEqual([{ id: "o0", label: "Ein Passwort", recommended: true }, { id: "o1", label: "No sign-in", recommended: false }]);
    await ask();
    expect(calls).toHaveLength(1);
  });

  it("stays as it is for an English text, a short answer or a failure", async () => {
    const english = setup(() => ({ texts: [] }));
    expect(await english.ask([{ author: "developer", text: "An app for our club." }])).toEqual(CARD);
    expect(english.calls).toHaveLength(0);
    expect(await setup(() => ({ texts: ["nur einer"] })).ask()).toEqual(CARD);
    expect(await setup(() => { throw new Error("offline"); }).ask()).toEqual(CARD);
  });
});
