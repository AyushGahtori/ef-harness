import { describe, expect, it } from "vitest";
import { settledAccess } from "../../src/pipeline/settled-access.js";

const answered = (...values: string[]) => settledAccess(values.map((value) => ({ value })));

describe("what the settled answers say about access", () => {
  it("has one space unless an answer asks for many", () => {
    expect(answered().oneSpace).toBe(true);
    expect(answered("single_space", "Just mine", "No multi-tenant setup.", "A single-tenant app").oneSpace).toBe(true);
    expect(answered("many_spaces").oneSpace).toBe(false);
    expect(answered("Many separate businesses").oneSpace).toBe(false);
    expect(answered("A multi-tenant service").oneSpace).toBe(false);
  });

  it("says nobody signs in only when the product plan does", () => {
    const plan = (signs: boolean[]) => ({ actors: signs.map((signs_in) => ({ name: "a", wants: "b", signs_in })) }) as never;
    expect(settledAccess([], plan([false, false])).noSignIn).toBe(true);
    expect(settledAccess([], plan([false, true])).noSignIn).toBe(false);
    expect(settledAccess([]).noSignIn).toBe(false);
    // A product plan with a sign-in: a feature builds it, so the setup does not.
    expect(settledAccess([], plan([false, true])).featureSignIn).toBe(true);
    expect(settledAccess([], plan([false, false])).featureSignIn).toBe(false);
    expect(settledAccess([]).featureSignIn).toBe(false);
  });
});
