// covers: B11 — while planning is stopped the chat model is told it cannot change how planning runs; the history is unchanged.
import { describe, expect, it } from "vitest";
import { chatPromptMessages, parseResumeWithChange, PLANNING_STOPPED_NOTE, CHAT_NOTE } from "../../src/resume/resume-reply.js";

const history = [
  { role: "user" as const, text: "make the checkout faster" },
  { role: "assistant" as const, text: "Planning stopped at feature plans." },
  { role: "user" as const, text: "can you split planning into four batches?" },
];

describe("the chat prompt while planning is stopped (B11)", () => {
  it("starts with the fixed notes, then the chat history in order", () => {
    const messages = chatPromptMessages(history, true);
    expect(messages.slice(0, 2)).toEqual([{ role: "system", text: CHAT_NOTE }, { role: "system", text: PLANNING_STOPPED_NOTE }]);
    expect(messages.slice(2)).toEqual(history);
  });

  it("the chat model is always told it does not write the project's code", () => {
    expect(CHAT_NOTE).toContain("Never write the project's code or files");
    expect(CHAT_NOTE).toContain("/build");
    expect(CHAT_NOTE).toContain("new chat");
  });

  it("the note says the model cannot change how planning runs, and how to resume", () => {
    expect(PLANNING_STOPPED_NOTE).toContain("You cannot change how planning runs");
    expect(PLANNING_STOPPED_NOTE).toContain("presses Retry or types continue");
    expect(PLANNING_STOPPED_NOTE).toContain("Answer questions only");
  });

  it("adds no stopped note while planning is not stopped", () => {
    expect(chatPromptMessages(history, false)).toEqual([{ role: "system", text: CHAT_NOTE }, ...history]);
  });

  it("an empty history while stopped is just the notes", () => {
    expect(chatPromptMessages([], true)).toEqual([{ role: "system", text: CHAT_NOTE }, { role: "system", text: PLANNING_STOPPED_NOTE }]);
  });
});

describe("parseResumeWithChange", () => {
  it("extracts the change instruction from leading and trailing retry/continue phrasing", () => {
    expect(parseResumeWithChange("continue, but change this feature to use dark mode")).toEqual({
      change: "change this feature to use dark mode",
    });
    expect(parseResumeWithChange("retry and remove the journal route")).toEqual({
      change: "remove the journal route",
    });
    expect(parseResumeWithChange("/retry, keep everything browser-only")).toEqual({
      change: "keep everything browser-only",
    });
    expect(parseResumeWithChange("add a search bar to the list page and continue")).toEqual({
      change: "add a search bar to the list page",
    });
  });

  it("returns null for plain questions and bare resume commands", () => {
    expect(parseResumeWithChange("what happened?")).toBeNull();
    expect(parseResumeWithChange("why did architecture fail?")).toBeNull();
    expect(parseResumeWithChange("retry")).toBeNull();
    expect(parseResumeWithChange("continue please")).toBeNull();
  });
});
