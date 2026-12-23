// covers: AREA-PIPELINE — a model read of the settled answers finds clashes the keyword rules miss, and never blocks on failure
import { describe, expect, it } from "vitest";
import { modelAnswerConflicts, noteAnswerConflictShown } from "../../src/pipeline/answer-model-check.js";
import type { ParsedDecisionInfo } from "../../src/pipeline/spec-expansion-stage.js";
import type { ModelGateway } from "../../src/models/model-gateway.js";

const decision = (criterionId: string, value: string): ParsedDecisionInfo =>
  ({ nodeId: `d:${criterionId}`, criterionId, title: criterionId, text: value, value, status: "settled" }) as ParsedDecisionInfo;

const answers = [decision("auth", "Nobody has to prove who they are"), decision("data", "Each family sees only their own list")];

function store() {
  const meta = new Map<string, string>();
  return { getMeta: (key: string) => meta.get(key) ?? null, setMeta: (key: string, value: string) => void meta.set(key, value) };
}

function gateway(reply: () => Promise<Record<string, unknown>>) {
  const calls = { count: 0 };
  const value = {
    adapterForRole: () => ({
      completeJson: async () => {
        calls.count += 1;
        return { parsed: await reply() };
      },
    }),
  } as unknown as ModelGateway;
  return { value, calls };
}

const found = { conflicts: [{ a: 1, b: 2, why: "Without a sign-in families cannot be told apart.", options: ["One shared list", "Each family signs in"] }] };

describe("model check of the settled answers", () => {
  it("asks once per set of answers and does not ask an answered pair again", async () => {
    const stateDb = store();
    const model = gateway(async () => found);
    const first = await modelAnswerConflicts({ stateDb, decisions: answers, modelGateway: model.value });
    expect(first).toHaveLength(1);
    expect(first[0]!.resolutionOptions).toEqual(["One shared list", "Each family signs in"]);
    // Not shown to the owner yet (a stop came in between): it is still open.
    expect(await modelAnswerConflicts({ stateDb, decisions: answers, modelGateway: model.value })).toEqual(first);
    noteAnswerConflictShown(stateDb, first[0]!.criterionIds[0]!);
    expect(await modelAnswerConflicts({ stateDb, decisions: answers, modelGateway: model.value })).toEqual([]);
    expect(model.calls.count).toBe(1);
    const changed = [decision("auth", "Each family signs in"), answers[1]!];
    expect(await modelAnswerConflicts({ stateDb, decisions: changed, modelGateway: model.value })).toEqual([]);
    expect(model.calls.count).toBe(2);
  });

  it("asks about each pair it found, one at a time, and then stops", async () => {
    const three = [...answers, decision("offline", "Works without internet")];
    const model = gateway(async () => ({ conflicts: [found.conflicts[0], { ...found.conflicts[0], a: 2, b: 3 }] }));
    const stateDb = store();
    const run = () => modelAnswerConflicts({ stateDb, decisions: three, modelGateway: model.value });
    for (const left of [2, 1]) {
      const open = await run();
      expect(open).toHaveLength(left);
      noteAnswerConflictShown(stateDb, open[0]!.criterionIds[0]!);
    }
    expect(await run()).toEqual([]);
    expect(model.calls.count).toBe(1);
  });

  it("finds nothing with no model, a model error, a slow model or an unreadable reply", async () => {
    expect(await modelAnswerConflicts({ stateDb: store(), decisions: answers, modelGateway: undefined })).toEqual([]);
    const failing = gateway(async () => {
      throw new Error("429");
    });
    const stateDb = store();
    expect(await modelAnswerConflicts({ stateDb, decisions: answers, modelGateway: failing.value })).toEqual([]);
    expect(await modelAnswerConflicts({ stateDb, decisions: answers, modelGateway: failing.value })).toEqual([]);
    expect(failing.calls.count).toBe(1);
    const slow = gateway(() => new Promise(() => {}));
    expect(await modelAnswerConflicts({ stateDb: store(), decisions: answers, modelGateway: slow.value, limitMs: 10 })).toEqual([]);
    const odd = gateway(async () => ({ conflicts: [{ a: 1, b: 1 }, { a: 9, b: 2 }, "x"] }));
    expect(await modelAnswerConflicts({ stateDb: store(), decisions: answers, modelGateway: odd.value })).toEqual([]);
  });
});
