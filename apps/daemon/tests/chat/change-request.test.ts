// covers: AREA-CHAT — M4: a finished project takes new work, and questions stay chat
import { describe, expect, it } from "vitest";
import { isChangeRequest } from "../../src/chat/change-request.js";

describe("a message on a finished project", () => {
  it("is new work only when it clearly asks for a change", () => {
    for (const text of ["add dark mode", "Please fix the save button", "can you make the buttons blue", "the save button does nothing"]) {
      expect(isChangeRequest(text), text).toBe(true);
    }
    for (const text of ["hi", "how does login work here?", "what can you do?", "is it broken?", "thanks, that looks good"]) {
      expect(isChangeRequest(text), text).toBe(false);
    }
  });
});
