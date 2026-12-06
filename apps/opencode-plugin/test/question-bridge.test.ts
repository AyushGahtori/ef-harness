import { describe, expect, it } from "vitest";
import {
  DECIDE_LATER,
  USE_RECOMMENDATION,
  buildAnswerParams,
  cardToQuestion,
  isOpenCard,
  parseAnswerPairs,
  splitAnswer,
  splitOptionText,
  toolResultText,
  translateAnswers,
  type QuestionCard,
} from "../src/server/question-bridge.js";

const card: QuestionCard = {
  batchId: "batch-1",
  status: "open",
  questions: [
    {
      questionId: "Q-CUTOFF",
      criterionId: "project.cutoff",
      text: "At 11:00, what happens to new orders?",
      whyAsking: "Drives the order state machine and what colleagues see",
      optionsVersion: 2,
      mustAsk: true,
      options: [
        { id: "opt-soft", label: "Soft warning only", recommended: false },
        { id: "opt-hard", label: "Hard lock at 11:00 — Needs a server clock and a locked state (Recommended)", recommended: true },
      ],
    },
    {
      questionId: "Q-STAGE",
      text: "What stage is this?",
      optionsVersion: 0,
      offerDefaultOrDefer: true,
      options: [
        { id: "opt-proto", label: "Prototype", recommended: true },
        { id: "opt-prod", label: "Production", recommended: false },
      ],
    },
  ],
};

describe("splitOptionText", () => {
  it("splits 'label — consequence' and drops the trailing marker from the description", () => {
    expect(splitOptionText("Hard lock — Needs a clock. (Recommended)")).toEqual({ label: "Hard lock", description: "Needs a clock." });
  });
  it("keeps short plain labels and clips very long ones, keeping the full text as the description", () => {
    expect(splitOptionText("Prototype")).toEqual({ label: "Prototype", description: "" });
    const long = "x".repeat(200);
    const split = splitOptionText(long);
    expect(split.label.length).toBeLessThanOrEqual(70);
    expect(split.description).toBe(long);
  });
});

describe("cardToQuestion", () => {
  const { input, map } = cardToQuestion(card);
  it("maps each question, puts the recommended option first and marks mustAsk as Required", () => {
    expect(input.questions).toHaveLength(2);
    expect(input.questions[0]?.header.startsWith("Required: ")).toBe(true);
    expect(input.questions[0]?.header.length).toBeLessThanOrEqual(30);
    expect(input.questions[0]?.options[0]?.label).toBe("Hard lock at 11:00 (Recommended)");
    expect(input.questions[0]?.options[0]?.description).toBe("Needs a server clock and a locked state");
    expect(input.questions[0]?.options.map((o) => o.label)).toEqual(["Hard lock at 11:00 (Recommended)", "Soft warning only"]);
  });
  it("adds the use-recommendation and decide-later options only when offered", () => {
    expect(input.questions[0]?.options.map((o) => o.label)).not.toContain(DECIDE_LATER);
    expect(input.questions[1]?.options.map((o) => o.label).slice(-2)).toEqual([USE_RECOMMENDATION, DECIDE_LATER]);
  });
  it("remembers ids and versions for the answer translation", () => {
    expect(map.batchId).toBe("batch-1");
    expect(map.entries[0]).toMatchObject({ questionId: "Q-CUTOFF", optionsVersion: 2, recommendedId: "opt-hard" });
    expect(map.entries[0]?.labelToId["Soft warning only"]).toBe("opt-soft");
  });
});

describe("isOpenCard", () => {
  it("is false for answered, superseded, empty and missing cards", () => {
    expect(isOpenCard(card)).toBe(true);
    expect(isOpenCard({ ...card, status: "answered" })).toBe(false);
    expect(isOpenCard({ ...card, status: "superseded" })).toBe(false);
    expect(isOpenCard({ ...card, questions: [] })).toBe(false);
    expect(isOpenCard(null)).toBe(false);
  });
});

describe("answers", () => {
  const { map } = cardToQuestion(card);
  const result = (a: string, b: string): string =>
    `User has answered your questions: "At 11:00, what happens to new orders?"="${a}", "What stage is this?"="${b}". You can now continue with the user's answers in mind.`;

  it("parses the tool result pairs in order", () => {
    expect(parseAnswerPairs(result("Soft warning only", "Prototype"))).toEqual([
      { question: "At 11:00, what happens to new orders?", answer: "Soft warning only" },
      { question: "What stage is this?", answer: "Prototype" },
    ]);
  });

  it("splits multi-select text into known labels plus free text", () => {
    expect(splitAnswer("Prototype, Production, and also staging", ["Prototype", "Production"])).toEqual({
      labels: ["Prototype", "Production"],
      custom: "and also staging",
    });
  });

  it("turns picked labels into discovery.answer intents resolved against the live card", () => {
    const actions = translateAnswers(map, result("Soft warning only", "Production"));
    expect(actions.map((a) => a.method)).toEqual(["discovery.answer", "discovery.answer"]);
    const first = actions[0];
    if (first?.method !== "discovery.answer") throw new Error("expected an answer");
    expect(buildAnswerParams(first.intent, undefined)).toEqual({ questionId: "Q-CUTOFF", optionsVersion: 2, selectedOptionIds: ["opt-soft"] });
  });

  it("uses the CURRENT optionsVersion and re-finds an option by label when ids moved", () => {
    const actions = translateAnswers(map, result("Soft warning only", "Production"));
    const first = actions[0];
    if (first?.method !== "discovery.answer") throw new Error("expected an answer");
    const moved: QuestionCard = {
      batchId: "batch-1",
      status: "open",
      questions: [
        {
          questionId: "Q-CUTOFF",
          text: "At 11:00, what happens to new orders?",
          optionsVersion: 5,
          options: [
            { id: "opt-new-soft", label: "Soft warning only", recommended: false },
            { id: "opt-new-hard", label: "Hard lock at 11:00 — Needs a server clock and a locked state (Recommended)", recommended: true },
          ],
        },
      ],
    };
    expect(buildAnswerParams(first.intent, moved)).toEqual({ questionId: "Q-CUTOFF", optionsVersion: 5, selectedOptionIds: ["opt-new-soft"] });
  });

  it("skips a question that is no longer open instead of failing", () => {
    const actions = translateAnswers(map, result("Soft warning only", "Production"));
    const second = actions[1];
    if (second?.method !== "discovery.answer") throw new Error("expected an answer");
    const onlyFirst: QuestionCard = { ...card, questions: card.questions.slice(0, 1) };
    expect(buildAnswerParams(second.intent, onlyFirst)).toBeNull();
  });

  it("sends free text when the user typed their own answer", () => {
    const actions = translateAnswers(map, result("Ask the manager each morning", "Prototype"));
    const first = actions[0];
    if (first?.method !== "discovery.answer") throw new Error("expected an answer");
    expect(buildAnswerParams(first.intent, undefined)).toEqual({ questionId: "Q-CUTOFF", freeText: "Ask the manager each morning" });
  });

  it("answers 'Use your recommendation' for every question with one acceptRecommended call", () => {
    const actions = translateAnswers(map, result(USE_RECOMMENDATION, USE_RECOMMENDATION));
    // the first question does not offer it, so it is a plain unmatched text; only unanimous picks batch up
    expect(actions.length).toBeGreaterThan(0);
    const both = translateAnswers(
      { ...map, entries: map.entries.map((entry) => ({ ...entry, offerDefaultOrDefer: true })) },
      result(USE_RECOMMENDATION, USE_RECOMMENDATION),
    );
    expect(both).toEqual([{ method: "discovery.acceptRecommended", params: { batchId: "batch-1", scope: "batch", includeMustAsk: true } }]);
  });

  it("maps 'Decide later' to skipOrDefer", () => {
    const actions = translateAnswers(map, result("Soft warning only", DECIDE_LATER));
    expect(actions[1]).toEqual({ method: "discovery.skipOrDefer", params: { questionId: "Q-STAGE", reason: "Decide later" } });
  });
});

describe("toolResultText", () => {
  it("reads text out of the envelopes OpenCode and the AI SDK use", () => {
    expect(toolResultText({ type: "text", value: "hello" })).toBe("hello");
    expect(toolResultText("plain")).toBe("plain");
    expect(toolResultText([{ type: "text", text: "a" }, { type: "text", text: "b" }])).toBe("a\nb");
  });
});
