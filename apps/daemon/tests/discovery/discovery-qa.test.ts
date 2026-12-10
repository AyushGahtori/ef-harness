import { describe, expect, it } from "vitest";
import type { ActiveProjectRuntime } from "../../src/project/project-runtime.js";
import { readDiscoveryQa } from "../../src/discovery/discovery-qa.js";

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

function decision(
  overrides: Partial<FakeDecision["fields"]> & { id: string; title?: string },
): FakeDecision {
  const { id, title, ...fields } = overrides;
  return {
    id,
    version: 1,
    title: title ?? `Decision ${id}`,
    text: "",
    credit: 0,
    fields: { criterion: id, status: "settled", value: "", ...fields },
  };
}

describe("readDiscoveryQa", () => {
  it("lists asked questions with their answers and leaves open criteria out", async () => {
    const section = await readDiscoveryQa({
      ensureProject: async () =>
        runtimeWith([
          decision({ id: "app-name", value: "Ledgerly", basis: "explicit" }),
          decision({ id: "still-open", status: "open", value: "" }),
        ]),
    });

    expect(section.entries).toEqual([
      {
        criterionId: "app-name",
        // The question text comes from the discovery catalog when one exists for the criterion; never empty.
        question: expect.any(String),
        answer: "Ledgerly",
        status: "settled",
        basis: "explicit",
        recommended: false,
        chosenForYou: false,
        mustAsk: false,
        source: "asked",
      },
    ]);
  });

  it("marks a default or delegated settlement as chosen for you", async () => {
    const section = await readDiscoveryQa({
      ensureProject: async () =>
        runtimeWith([
          decision({ id: "theme", value: "dark", basis: "defaulted" }),
          decision({ id: "storage", value: "sqlite", basis: "delegated" }),
          decision({ id: "auth", value: "email", basis: "explicit" }),
        ]),
    });

    const byId = Object.fromEntries(
      section.entries.map((entry) => [entry.criterionId, entry.chosenForYou]),
    );
    expect(byId).toEqual({ theme: true, storage: true, auth: false });
  });

  it("marks the answer recommended when the selected option is the recommended one", async () => {
    const section = await readDiscoveryQa({
      ensureProject: async () =>
        runtimeWith([
          decision({
            id: "hosting",
            value: "",
            basis: "explicit",
            selectedOptionId: "local",
            recommended_option_id: "local",
          }),
          decision({
            id: "db",
            value: "",
            basis: "explicit",
            selectedOptionId: "cloud",
            recommended_option_id: "local",
          }),
        ]),
    });

    const byId = Object.fromEntries(
      section.entries.map((entry) => [entry.criterionId, entry.recommended]),
    );
    expect(byId).toEqual({ hosting: true, db: false });
  });

  it("shows a non-text value as short JSON and truncates long text", async () => {
    const long = "x".repeat(500);
    const section = await readDiscoveryQa({
      ensureProject: async () =>
        runtimeWith([
          decision({ id: "limits", value: { maxUsers: 5 }, basis: "explicit" }),
          decision({ id: "notes", value: long, basis: "explicit" }),
        ]),
    });

    const answers = Object.fromEntries(
      section.entries.map((entry) => [entry.criterionId, entry.answer]),
    );
    expect(answers.limits).toBe('{"maxUsers":5}');
    expect(answers.notes).toHaveLength(300);
  });
});
