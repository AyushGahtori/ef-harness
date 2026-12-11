// covers: B11 — while planning is stopped the chat model is told it cannot change how planning runs; the history is unchanged.
import { describe, expect, it } from "vitest";
import { chatPromptMessages, PLANNING_STOPPED_NOTE } from "../../src/resume/resume-reply.js";

const history = [
  { role: "user" as const, text: "make the checkout faster" },
  { role: "assistant" as const, text: "Planning stopped at feature plans." },
  { role: "user" as const, text: "can you split planning into four batches?" },
];

describe("the chat prompt while planning is stopped (B11)", () => {
  it("starts with the fixed note, then the chat history in order", () => {
    const messages = chatPromptMessages(history, true);
    expect(messages[0]).toEqual({ role: "system", text: PLANNING_STOPPED_NOTE });
    expect(messages.slice(1)).toEqual(history);
  });

  it("the note says the model cannot change how planning runs, and how to resume", () => {
    expect(PLANNING_STOPPED_NOTE).toContain("You cannot change how planning runs");
    expect(PLANNING_STOPPED_NOTE).toContain("presses Retry or types continue");
    expect(PLANNING_STOPPED_NOTE).toContain("Answer questions only");
  });

  it("adds nothing while planning is not stopped", () => {
    expect(chatPromptMessages(history, false)).toEqual(history);
  });

  it("an empty history while stopped is just the note", () => {
    expect(chatPromptMessages([], true)).toEqual([{ role: "system", text: PLANNING_STOPPED_NOTE }]);
  });
});
