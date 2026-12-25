// covers: AREA-DISCOVERY — the model's guess alone opens no topic the person's words did not raise
import type { OpeningReviewResult } from "@ef-harness/discovery";
import { describe, expect, it } from "vitest";
import { raisedGate, resolveActivatedPackIds } from "../../src/discovery/discovery-catalog.js";

const GUESSES = ["auth", "payments", "api", "privacy", "notifications", "ai-llm", "cli", "browser-extension", "desktop", "mobile"];
const review = { ok: true, certainDomains: GUESSES.map((pack) => ({ pack })), uncertainDomains: [] } as unknown as OpeningReviewResult;
const TODO = "A to-do list where I write down what I have to do, tick things off and see what is left.";

describe("a topic only the model raised", () => {
  it("is left closed for a description EF can read", () => {
    const packs = resolveActivatedPackIds(TODO, [], review, []);
    for (const pack of ["payments", "api", "privacy-scale-obs", "notifications", "ai-llm", "cli", "browser-extension", "desktop", "mobile"]) {
      expect(packs, pack).not.toContain(pack);
    }
  });

  it("is opened when the words name it", () => {
    const said = "An AI assistant on the command line that summarises notes, calls our API, follows GDPR and lets me know when it is done.";
    const packs = resolveActivatedPackIds(said, [], review, []);
    for (const pack of ["ai-llm", "cli", "api", "privacy-scale-obs", "notifications"]) expect(packs, pack).toContain(pack);
  });

  it("stands for another language that was not put into English", () => {
    const packs = resolveActivatedPackIds("Eine Liste für meine Aufgaben, und ich möchte sie abhaken.", [], review, []);
    for (const pack of ["api", "privacy-scale-obs", "notifications", "ai-llm", "desktop", "mobile"]) expect(packs, pack).toContain(pack);
  });

  it("does not make a to-do list or a bakery choose how to sign in", () => {
    expect(raisedGate("auth.needed", TODO)).toEqual({ raised: false, plain: "public_anonymous" });
    for (const said of ["Members see the training times", "People sign in first", "People pay in the app"]) {
      expect(raisedGate("auth.needed", said)?.raised, said).toBe(true);
    }
  });
});
