// covers: AREA-DISCOVERY — the answer a person gives is stored as the clean option label (spec 16 WP12)
import { describe, expect, it } from "vitest";
import { resolveAnswerValue } from "../../src/discovery/discovery-controller-support.js";

type CardItem = Parameters<typeof resolveAnswerValue>[0];

function cardWith(options: { id: string; label: string }[]): CardItem {
  return { options } as unknown as CardItem;
}

describe("resolveAnswerValue stores the clean label (WP12)", () => {
  it("stores the cleaned label of the chosen option, not its id", () => {
    const card = cardWith([{ id: "opt_admin_seeded_catalog", label: "Admin seeded catalog" }]);
    expect(resolveAnswerValue(card, ["opt_admin_seeded_catalog"], "")).toBe("Admin seeded catalog");
  });

  it("shows an id that is not on the card as words, never as a raw id or Choice N", () => {
    expect(resolveAnswerValue(null, ["opt_admin_seeded_catalog"], "")).toBe("Admin seeded catalog");
    expect(resolveAnswerValue(null, [""], "")).not.toMatch(/^Choice \d+$/);
  });
});
