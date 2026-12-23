// covers: AREA-DISC — M6: your own documents are found by name and labelled as information
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { answerDocumentOffer, documentQuestionForCards, documentQuestionOpen, findUserDocuments, offerUserDocuments, userDocumentsText } from "../../src/discovery/user-documents.js";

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

describe("the documents question after a card answer (M6)", () => {
  const offered = () => {
    const meta = new Map<string, string>();
    const db = { getMeta: (key: string) => meta.get(key) ?? null, setMeta: (key: string, value: string) => void meta.set(key, value) };
    offerUserDocuments(db, [{ file: "README.md", chars: 3, excerpt: "app" }]);
    return { db, meta };
  };

  it("is put once, and yes or no answers it", () => {
    for (const [answer, used] of [["yes", true], ["no", false]] as const) {
      const { db, meta } = offered();
      expect(documentQuestionForCards(db)).toBe("I found README.md (1 page) in your folder. Use them? Say yes or no.");
      expect(documentQuestionForCards(db)).toBeNull();
      expect(documentQuestionOpen(db)).toBe(true);
      expect(answerDocumentOffer(db, answer, "used")).toHaveProperty("reply");
      expect((meta.get("used") ?? "").includes("README.md")).toBe(used);
      expect(documentQuestionForCards(db)).toBeNull();
    }
  });

  it("asks a waiting message's question twice at most, then goes on with both messages", () => {
    const { db } = offered();
    expect(answerDocumentOffer(db, "build a recipe app", "used")).toHaveProperty("reply");
    expect(answerDocumentOffer(db, "what do you mean", "used")).toHaveProperty("reply");
    expect(answerDocumentOffer(db, "just build it", "used")).toEqual({ text: "build a recipe app\n\njust build it" });
    expect(documentQuestionOpen(db)).toBe(false);
  });

  it("does not swallow another message", () => {
    const { db } = offered();
    documentQuestionForCards(db);
    expect(answerDocumentOffer(db, "pause", "used")).toBeNull();
    expect(documentQuestionOpen(db)).toBe(false);
    expect(documentQuestionForCards(db)).toBeNull();
    expect(answerDocumentOffer(db, "add dark mode", "used")).toHaveProperty("reply");
    expect(answerDocumentOffer(db, "yes", "used")).toEqual({ text: "add dark mode" });
  });
});
