// covers: AREA-DISCOVERY — expert points about paying wait until the person has said that people pay inside the app
import type { DecisionRecord, OpeningReviewResult } from "@ef-harness/discovery";
import { describe, expect, it } from "vitest";
import { asksHowPaid, extractNegativeConstraints, paysInApp, resolveActivatedPackIds } from "../../src/discovery/discovery-catalog.js";

const BAKERY = "An app for my shop. It is a bakery. People see our breads and cakes with prices and can order something to pick up. I see the orders and mark them ready.";
const TODO = "A to-do list where I write down what I have to do, tick things off and see what is left.";
const guessed = { ok: true, certainDomains: [{ pack: "payments" }], uncertainDomains: [] } as unknown as OpeningReviewResult;

const packs = (said: string, decisions: readonly DecisionRecord[] = []) =>
  resolveActivatedPackIds(said, decisions, guessed, extractNegativeConstraints(said));

function howPaid(value: string): DecisionRecord {
  return { fields: { criterion: "money.how_paid", status: "settled", basis: "explicit", value } } as unknown as DecisionRecord;
}

describe("how people pay", () => {
  it("is asked of a bakery the model guesses payments for, and nothing about paying is opened yet", () => {
    expect(packs(BAKERY)).not.toContain("payments");
    expect(asksHowPaid(BAKERY, true, true)).toBe(true);
  });

  it("is never asked of an app without money", () => {
    expect(asksHowPaid(TODO, true, true)).toBe(false);
    expect(packs(TODO)).not.toContain("payments");
  });

  it("is asked in a language EF cannot read when the model saw money", () => {
    expect(asksHowPaid("Meine Kunden bestellen Brot", false, true)).toBe(true);
    expect(asksHowPaid("Meine Liste", false, false)).toBe(false);
  });

  it("is not asked once said, and only paying in the app opens the payment points", () => {
    const courses = "An app that sells my online courses. People pay in the app and then watch the lessons.";
    expect(asksHowPaid(courses, true, true)).toBe(false);
    expect(packs(courses)).toContain("payments");
    expect(paysInApp(BAKERY, [howPaid("They pay online, in the app")])).toBe(true);
    expect(packs(`${BAKERY}\nThey pay online, in the app`)).toContain("payments");
    for (const answer of ["They pay in person, for example when they pick it up", "Nothing is paid"]) {
      const said = `${BAKERY}\n${answer}`;
      expect(paysInApp(said, [howPaid(answer)]), answer).toBe(false);
      expect(packs(said), answer).not.toContain("payments");
      expect(asksHowPaid(said, true, true), answer).toBe(false);
    }
  });
});
