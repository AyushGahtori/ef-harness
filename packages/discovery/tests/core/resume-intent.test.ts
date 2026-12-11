// covers: B9.1 — a resume request is understood whole and typo-tolerant, and a real answer is never swallowed.
import { describe, expect, it } from "vitest";
import { editDistance, isPlanningResumeText, normalizeResumeText } from "../../src/core/existing-code.js";

describe("isPlanningResumeText: the resume words", () => {
  it.each([
    "continue",
    "retry",
    "resume",
    "go on",
    "keep going",
    "carry on",
    "pick up where you left off",
    "/retry",
    "retry from where it stopped",
    "run planning again",
    "press retry",
  ])("accepts %j", (text) => {
    expect(isPlanningResumeText(text)).toBe(true);
  });
});

describe("isPlanningResumeText: punctuation, case and 'pls'", () => {
  it.each(["Continue", "CONTINUE!", "continue.", "  retry  ", "Retry!!!", "continue pls", "pls continue", "Pls, retry", "go on pls", "/Retry"])(
    "accepts %j",
    (text) => {
      expect(isPlanningResumeText(text)).toBe(true);
    },
  );
});

describe("isPlanningResumeText: one-word typos within edit distance 2", () => {
  it.each(["contniue", "contineu", "contnue", "continuee", "retyr", "rertry", "resme", "resumee", "continew"])(
    "accepts the typo %j",
    (text) => {
      expect(isPlanningResumeText(text)).toBe(true);
    },
  );

  it.each(["contniue pls", "Contniue!"])("accepts %j with punctuation or pls", (text) => {
    expect(isPlanningResumeText(text)).toBe(true);
  });
});

describe("isPlanningResumeText: real answers are not resumes", () => {
  it.each([
    "continue with stripe payments",
    "continue with the login form",
    "retry the login form",
    "resume the header design",
    "go on to the next screen",
    "yes",
    "ok",
    "okay",
    "try",
    "no",
    "sure, keep going with the catalog",
    "we should retry failed payments in the webhook",
  ])("rejects %j", (text) => {
    expect(isPlanningResumeText(text)).toBe(false);
  });

  it("rejects a message of 60 characters or more, even when it starts with a resume word", () => {
    const long = `continue ${"a".repeat(55)}`;
    expect(long.length).toBeGreaterThanOrEqual(60);
    expect(isPlanningResumeText(long)).toBe(false);
  });

  it("rejects empty and blank text", () => {
    expect(isPlanningResumeText("")).toBe(false);
    expect(isPlanningResumeText("   ")).toBe(false);
    expect(isPlanningResumeText("!!!")).toBe(false);
  });
});

describe("normalizeResumeText and editDistance", () => {
  it("normalises case, punctuation and pls", () => {
    expect(normalizeResumeText("  Continue, PLS!! ")).toBe("continue");
    expect(normalizeResumeText("/retry")).toBe("retry");
    expect(normalizeResumeText("go-on")).toBe("go on");
  });

  it("counts a transposition as two edits", () => {
    expect(editDistance("contniue", "continue")).toBe(2);
    expect(editDistance("retyr", "retry")).toBe(2);
    expect(editDistance("continue", "continue")).toBe(0);
  });
});
