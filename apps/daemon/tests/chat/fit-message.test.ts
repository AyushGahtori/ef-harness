// covers: AREA-CHAT — M7: a long message is never cut silently
import { describe, expect, it } from "vitest";
import { fitMessage } from "../../src/chat/fit-message.js";
import { keepLongMessage } from "../../src/chat/long-message.js";
import { existingCodeResearchFacts } from "../../src/discovery/discovery-existing-code.js";

describe("a long message", () => {
  it("stays within the limit and says the end was not read", () => {
    const fitted = fitMessage("a".repeat(12_300));
    expect(fitted.length).toBe(4_000);
    expect(fitted).toContain("12,300 characters long");
    expect(fitted).toContain("kept with the project");
    expect(fitMessage("  short  ")).toBe("short");
  });

  it("is kept whole for the design step, without secrets, newest kept when the room runs out", () => {
    const key = ["sk-", "proj-Qm7Zr2Xk9Lp4Vt8Nw3Hs6Jd1Fg5Bc0Ya"].join("");
    const kept = keepLongMessage("earlier spec", `build a shop, key ${key} end-marker`);
    expect(kept).toContain("earlier spec");
    expect(kept).toContain("end-marker");
    expect(kept).not.toContain(key);
    expect(keepLongMessage("o".repeat(40_000), "newest")).toContain("newest");
    expect(existingCodeResearchFacts(null, null, kept).map((fact) => fact.id)).toEqual(["owner-long-message"]);
  });
});
