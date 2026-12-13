// covers: AREA-EXEC — a task brief stays within its size, keeping every section
import { describe, expect, it } from "vitest";
import { MAX_BRIEF_CHARS, limitBrief } from "../../src/execution/build-coordinator-support.js";

describe("brief size limit", () => {
  it("leaves a short brief alone", () => {
    expect(limitBrief("# Goal\nAdd alpha")).toBe("# Goal\nAdd alpha");
  });

  it("cuts the long sections and keeps the others whole", () => {
    const brief = ["# Goal\nAdd alpha", `# Requirements\n${"long ".repeat(9_000)}`, "# Files you may write\nsrc/alpha.ts", `# Contracts\n${"x".repeat(20_000)}`, "# Checks\ncheck-alpha"].join("\n\n");
    const cut = limitBrief(brief);
    expect(cut.length).toBeLessThanOrEqual(MAX_BRIEF_CHARS);
    for (const part of ["# Goal\nAdd alpha", "# Requirements", "# Files you may write\nsrc/alpha.ts", "# Contracts", "# Checks\ncheck-alpha", "kb.search"]) expect(cut).toContain(part);
  });

  it("holds the limit even for thousands of small paragraphs", () => {
    expect(limitBrief(Array.from({ length: 4_000 }, (_, i) => `rule ${i}`).join("\n\n")).length).toBeLessThanOrEqual(MAX_BRIEF_CHARS);
  });
});
