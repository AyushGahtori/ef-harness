// covers: AREA-DISCOVERY — the costly reviewer and reword calls are not made again for words that did not change
import { describe, expect, it } from "vitest";
import { onceClarified, type ClarifyOrchestrator } from "../../src/discovery/clarify-cache.js";
import { runProjectLocalCriticIfNeeded } from "../../src/discovery/discovery-controller-critic.js";

function meta() {
  const values = new Map<string, string>();
  return { getMeta: (key: string) => values.get(key) ?? null, setMeta: (key: string, value: string) => void values.set(key, value) };
}

describe("the question rewording", () => {
  it("is asked once for the same question and words, again when the words change, and again after a failure", async () => {
    let calls = 0;
    let answers = false;
    const model = {
      runClarify: async (request: { quotes: readonly string[] }) => {
        calls += 1;
        return { ok: answers, blocked: null, text: `About ${request.quotes[0] ?? ""}?`, options: [] };
      },
    } as unknown as ClarifyOrchestrator;
    const cached = onceClarified(meta(), model);
    const ask = (quote: string) => cached.runClarify({ questionId: "Q-1", criterionId: "a.b", quotes: [quote], options: [], situation: "s" } as never);

    await ask("cakes");
    answers = true;
    await ask("cakes");
    expect(calls).toBe(2);
    expect((await ask("cakes")).text).toBe("About cakes?");
    expect(calls).toBe(2);
    await ask("pies");
    expect(calls).toBe(3);
  });
});

describe("the project reviewer", () => {
  const brief = "I run a small bakery and I want customers to order custom cakes, and a list where I can mark orders ready.";
  const turn = (text: string, target: string | null = null) => ({ author: "developer", text, target });

  it("reads the description once: picked answers and 'defaults for the rest' do not call it again", async () => {
    const turns = [turn(brief)];
    const decisions: unknown[] = [];
    let calls = 0;
    const self = {
      connectionDown: false,
      now: () => 0,
      emitActivity: () => undefined,
      modelGateway: {
        adapterForRole: () => ({
          completeTurn: async () => {
            calls += 1;
            return { text: "", parsed: { questions: [] }, finishReason: "stop" };
          },
        }),
      },
    };
    const runtime = { workItemId: "w", stateDb: meta(), discovery: { repo: { listDecisions: () => decisions, listTurns: () => turns } } };
    const run = () =>
      runProjectLocalCriticIfNeeded(self as never, runtime as never, turns.map((t) => t.text).join("\n\n"), []);

    await run();
    turns.push(turn("Pay at the bakery on pickup", "Q-PROJ-PAYMENT"));
    decisions.push({ fields: { criterion: "payments.method", status: "settled", value: "on_pickup" }, text: "" });
    await run();
    turns.push(turn("Just pick sensible simple defaults for the rest."));
    await run();
    expect(calls).toBe(1);

    turns.push(turn("Customers should also be able to see photos of past cakes."));
    await run();
    expect(calls).toBe(2);
  });
});
