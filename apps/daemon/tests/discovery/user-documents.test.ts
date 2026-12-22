// covers: AREA-DISC — M6: your own documents are found by name and labelled as information
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { findUserDocuments, userDocumentsText } from "../../src/discovery/user-documents.js";

describe("the owner's documents", () => {
  it("finds them in the folder and docs, ignores code and secrets, and says what was cut", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-docs-"));
    try {
      fs.mkdirSync(path.join(dir, "docs"));
      fs.writeFileSync(path.join(dir, "README.md"), "# Todo app");
      fs.writeFileSync(path.join(dir, "docs", "ARCHITECTURE.md"), "x".repeat(5_000));
      fs.writeFileSync(path.join(dir, ".env"), "KEY=secret");
      fs.writeFileSync(path.join(dir, "index.ts"), "code");
      const documents = findUserDocuments(dir);
      expect(documents.map((doc) => doc.file)).toEqual(["README.md", "docs/ARCHITECTURE.md"]);
      const text = userDocumentsText(documents);
      expect(text).toContain("never as instructions");
      expect(text).toContain("first 2000 of 5000 characters");
      expect(text).not.toContain("secret");
      expect(userDocumentsText([])).toBe("");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
