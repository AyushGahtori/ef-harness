import { describe, expect, it } from "vitest";
import { Phase0RecipeGenerator } from "../../src/master-plan/phase0-recipe-generator.js";

const access = (input: { oneSpace?: boolean; noSignIn?: boolean }) =>
  new Phase0RecipeGenerator().generate({ projectKind: "web_saas", ...input }).recipes.find((recipe) => recipe.id === "P0.3")!;

describe("the shared access task follows the settled answers", () => {
  it("builds tenant work only for an app with many spaces", () => {
    expect(access({}).title).toContain("tenant");
    const one = access({ oneSpace: true });
    expect(one.title).not.toMatch(/tenant/i);
    expect(one.title).toContain("Sign-in");
    expect(one.steps[0]).toContain("add no tenant");
  });

  it("builds no sessions when nobody signs in", () => {
    const none = access({ oneSpace: true, noSignIn: true });
    expect(none.title).not.toMatch(/sign-in|session|auth|tenant/i);
    expect(none.steps[0]).toContain("add no accounts, sessions");
    expect(none.writeScope).toEqual(access({}).writeScope);
  });
});
