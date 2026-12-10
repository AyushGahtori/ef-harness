// covers: AREA-DISCOVERY — option labels keep real answers (spec 16 WP12)
import { describe, expect, it } from "vitest";
import { cleanOptionLabel, optionLabelFromId } from "../../src/selector/plain-english.js";

const CRITERIA = ["billing.activation", "project.checkout_order_scope"];
const PLACEHOLDER = /^Choice \d+$/;

describe("cleanOptionLabel (WP12)", () => {
  it("keeps labels that only look dotted: Next.js, e.g. admins, package.json", () => {
    expect(cleanOptionLabel("Next.js", "opt_nextjs", CRITERIA)).toBe("Next.js");
    expect(cleanOptionLabel("e.g. admins", "opt_admins", CRITERIA)).toBe("e.g. admins");
    expect(cleanOptionLabel("package.json", "opt_manifest", CRITERIA)).toBe("package.json");
  });

  it("removes only the leaked catalog key and keeps the rest of the label", () => {
    expect(cleanOptionLabel("billing.activation: Stripe subscriptions", "opt_stripe", CRITERIA)).toBe(
      "Stripe subscriptions",
    );
  });

  it("turns the option id into words when the key is all that was left", () => {
    expect(cleanOptionLabel("project.checkout_order_scope", "opt_admin_seeded_catalog", CRITERIA)).toBe(
      "Admin seeded catalog",
    );
    expect(cleanOptionLabel("", "opt_admin_seeded_catalog", CRITERIA)).toBe("Admin seeded catalog");
  });

  it("never returns a Choice N placeholder, for any label or id, including empty strings", () => {
    const inputs = ["", " ", "Choice 1", "Choice 12", "choice 3", "project.checkout_order_scope", "opt_", "opt__", "42"];
    for (const label of inputs) {
      for (const id of inputs) {
        const out = cleanOptionLabel(label, id, CRITERIA);
        expect(out).not.toMatch(PLACEHOLDER);
        expect(out.trim().length).toBeGreaterThan(0);
      }
    }
  });
});

describe("optionLabelFromId", () => {
  it("strips the opt_ prefix and capitalises the words", () => {
    expect(optionLabelFromId("opt_admin_seeded_catalog")).toBe("Admin seeded catalog");
    expect(optionLabelFromId("opt_")).toBe("");
  });
});
