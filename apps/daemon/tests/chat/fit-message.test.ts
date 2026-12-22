// covers: AREA-CHAT — M7: a long message is never cut silently
import { describe, expect, it } from "vitest";
import { fitMessage } from "../../src/chat/fit-message.js";

describe("a long message", () => {
  it("stays within the limit and says the end was not read", () => {
    const fitted = fitMessage("a".repeat(12_300));
    expect(fitted.length).toBe(4_000);
    expect(fitted).toContain("12,300 characters long");
    expect(fitted).toContain("the end was not read");
    expect(fitMessage("  short  ")).toBe("short");
  });
});
