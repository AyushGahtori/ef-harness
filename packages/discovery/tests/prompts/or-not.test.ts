// covers: AREA-INTAKE — "if they come or not" is no denial: what the person said around it still counts
import { describe, expect, it } from "vitest";
import { ExactQuoteEvidenceVerifier, realignEvidenceSpans } from "../../src/prompts/exact-quote-evidence-verifier.js";

const check = (text: string, criterionId: string, value: string, quotes: readonly string[]) => {
  const turns = [{ id: "turn-0001", author: "developer", text, retracted: false, superseded: false }] as never;
  const spans = realignEvidenceSpans(turns, quotes.map((quote) => ({ turn: "turn-0001", start: 0, end: 0, quote })) as never);
  return new ExactQuoteEvidenceVerifier(turns).validateClaim(spans, { criterionId, basis: "explicit", value, activeCriteria: [criterionId] }).code;
};

const CLUB = "An app for our judo club. The trainers put in the training times. The members look at them and say if they come or not, so the trainer knows how many people to expect.";

describe("words that look like a denial and are none", () => {
  it.each([
    [CLUB, "product.purpose", "Members say whether they come, so the trainer knows how many to expect.", ["so the trainer knows how many people to expect"]],
    [CLUB, "actors.roles", "Trainers put in the training times; members say whether they come.", ["The members look at them and say if they come or not"]],
    ["Not only the owner, all of the staff change the stock list.", "actors.roles", "All staff change the stock list.", ["all of the staff change the stock list"]],
  ])("%s", (text, criterion, value, quotes) => {
    expect(check(text, criterion, value, quotes)).toBe("accepted");
  });

  it.each([
    ["I do not want members to see the names.", "actors.roles", "Members see the names.", ["members to see the names"]],
    ["Not the members, the trainers put in the times.", "actors.roles", "Members put in the times.", ["the trainers put in the times"]],
  ])("still counts a real denial: %s", (text, criterion, value, quotes) => {
    expect(check(text, criterion, value, quotes)).toBe("negation_dropped");
  });
});
