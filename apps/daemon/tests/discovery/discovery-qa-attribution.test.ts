import { describe, expect, it } from "vitest";
import type { ActiveProjectRuntime } from "../../src/project/project-runtime.js";
import { criterionTopic, readDiscoveryQa } from "../../src/discovery/discovery-qa.js";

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

function decision(id: string, title: string, fields: Record<string, unknown>): FakeDecision {
  return {
    id,
    version: 1,
    title,
    text: "",
    credit: 0,
    fields: { criterion: id, status: "settled", value: "", ...fields },
  };
}

describe("Context panel question and answer pairing", () => {
  it("never pairs an answer read from the opening message with a catalog question that was not asked", async () => {
    // The value was read out of the person's first message (rubric opening.5). The catalog question for this criterion
    // is about something else (cost), so the panel must not print that question above this answer.
    const section = await readDiscoveryQa({
      ensureProject: async () =>
        runtimeWith([
          decision("constraints.deadline_budget", "constraints.deadline_budget", {
            value: "Throughput constraint rather than a date: every lane must stay busy",
            basis: "explicit",
            evidence: [{ rubricId: "opening.5", turnId: "turn-0001", start: 1, end: 9, quote: "an agent never waits" }],
          }),
        ]),
    });

    const [entry] = section.entries;
    expect(entry?.source).toBe("message");
    expect(entry?.answer).toContain("Throughput constraint");
    expect(entry?.question).toBe("Constraints: deadline budget");
    expect(entry?.question).not.toMatch(/free and local/i);
  });

  it("keeps the question that was asked for a decision that records its question id", async () => {
    const section = await readDiscoveryQa({
      ensureProject: async () =>
        runtimeWith([
          decision("auth.session", "How long do sessions last, and is MFA required?", {
            question_id: "Q-AUTH-04",
            value: "Longer sessions with sign-out everywhere",
            basis: "explicit",
            selectedOptionId: "logout_all",
            evidence: [{ turnId: "turn-0072", start: 0, end: 9, quote: "Longer sessions" }],
          }),
        ]),
    });

    const [entry] = section.entries;
    expect(entry?.source).toBe("asked");
    expect(entry?.answer).toContain("sign out on all their devices");
  });

  it("turns a criterion id into a readable topic", () => {
    expect(criterionTopic("constraints.deadline_budget")).toBe("Constraints: deadline budget");
    expect(criterionTopic("product.purpose")).toBe("Product: purpose");
    expect(criterionTopic("simple")).toBe("Simple");
  });
});
