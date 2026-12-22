// covers: AREA-CHAT — M3: the chat is told the real state
import { describe, expect, it } from "vitest";
import { chatPromptMessages, statusNote } from "../../src/resume/resume-reply.js";

describe("the state the chat model is given", () => {
  it("says nothing is running, names the last failure, and comes before the history", () => {
    const note = statusNote({ phase: "plan_ready", running: "idle", lastError: "the reply was cut off" });
    expect(note).toContain("Project state: plan ready. Nothing is running. The last thing that failed: the reply was cut off");
    const messages = chatPromptMessages([{ role: "user" as const, text: "is it running?" }], false, note);
    expect(messages.map((message) => message.role)).toEqual(["system", "system", "user"]);
    expect(statusNote({ phase: "building", running: "a build", lastError: null })).toContain("Running now: a build.");
  });
});
