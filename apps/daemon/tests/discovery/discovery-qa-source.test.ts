import { describe, expect, it } from "vitest";
import type { ActiveProjectRuntime } from "../../src/project/project-runtime.js";
import { readDiscoveryQa } from "../../src/discovery/discovery-qa.js";

// BUG-034: a decision credited from the person's message (rubric evidence, no selected option) must read as "message",
// even when an old row still carries the question id it was asked as. An option-answered decision stays "asked".

type FakeDecision = {
  id: string;
  version: number;
  title: string;
  text: string;
  credit: 0 | 1;
  fields: Record<string, unknown> & { criterion: string; status: string; value: unknown };
};

function runtimeWith(decisions: FakeDecision[]): ActiveProjectRuntime {
  return {
    discovery: { repo: { listDecisions: () => decisions } },
    stateDb: { getMeta: () => null },
  } as unknown as ActiveProjectRuntime;
}

function decision(fields: FakeDecision["fields"] & { id: string }): FakeDecision {
  const { id, ...rest } = fields;
  return { id, version: 1, title: `Decision ${id}`, text: "", credit: 0, fields: { ...rest } };
}

describe("readDiscoveryQa source", () => {
  it("labels a message-credited decision as message with the criterion topic, even when it still has a question id", async () => {
    const section = await readDiscoveryQa({
      ensureProject: async () =>
        runtimeWith([
          decision({
            id: "deadline",
            criterion: "constraints.deadline_budget",
            status: "settled",
            value: "ship by June",
            basis: "explicit",
            question_id: "q-deadline",
            evidence: [{ rubricId: "constraints", turnId: "turn-0001", start: 0, end: 12, quote: "ship by June" }],
          }),
        ]),
    });

    expect(section.entries).toHaveLength(1);
    expect(section.entries[0]).toMatchObject({
      criterionId: "constraints.deadline_budget",
      question: "Constraints: deadline budget",
      answer: "ship by June",
      source: "message",
    });
  });

  it("keeps an option-answered decision as asked", async () => {
    const section = await readDiscoveryQa({
      ensureProject: async () =>
        runtimeWith([
          decision({
            id: "hosting",
            criterion: "hosting.target",
            status: "settled",
            value: "",
            basis: "explicit",
            question_id: "q-hosting",
            selectedOptionId: "local",
            evidence: [{ rubricId: "hosting", turnId: "turn-0002", start: 0, end: 5, quote: "local" }],
          }),
        ]),
    });

    expect(section.entries[0]).toMatchObject({ criterionId: "hosting.target", source: "asked" });
  });
});
