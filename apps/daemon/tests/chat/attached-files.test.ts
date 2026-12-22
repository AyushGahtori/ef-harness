// covers: AREA-CHAT — an attached file's text reaches the model
import { describe, expect, it } from "vitest";
import { keepAttachedFiles } from "../../src/chat/attached-files.js";
import { settledDecisionsSnapshot } from "../../src/discovery/settled-snapshot.js";

describe("attached files", () => {
  it("are kept by name, without secrets, and travel in the project snapshot", () => {
    const key = ["sk-", "proj-Qm7Zr2Xk9Lp4Vt8Nw3Hs6Jd1Fg5Bc0Ya"].join("");
    const first = keepAttachedFiles(null, [{ fileName: "spec.pdf", text: `Old line. Key ${key}` }]);
    expect(first).not.toContain(key);
    const second = keepAttachedFiles(first, [{ fileName: "notes.txt", text: "Keep it small." }, { fileName: "spec.pdf", text: "New line." }]);
    expect(second).toContain("New line.");
    expect(second).not.toContain("Old line.");
    expect(second).toContain("Keep it small.");
    expect(keepAttachedFiles(null, [{ fileName: "big.md", text: "x".repeat(20_000) }])).toContain("too long to include");
    expect(settledDecisionsSnapshot({ listDecisions: () => [] }, second)).toEqual({ decisions: {}, attachedFiles: second });
    expect(settledDecisionsSnapshot({ listDecisions: () => [] })).toEqual({ decisions: {} });
  });
});
