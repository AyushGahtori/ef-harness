// covers: AREA-DISC — W1.4 cross-pack recommended default contradiction guard & realistic owner simulator
import { describe, expect, it } from "vitest";
import { reconcileRecommendedOptions } from "../../src/discovery/recommended-default-guard.js";
// @ts-expect-error — ESM script outside tsconfig rootDir
import { answerDiscoveryQuestion, LOCALCRAFT_OWNER_SPEC } from "../../../../scripts/e2e/owner-simulator.mjs";

describe("W1.4 discovery recommended-default contradiction guard", () => {
  it("reassigns recommended option when default instant hard-delete contradicts settled soft-delete archive", () => {
    const settled = [
      {
        id: "DEC-1",
        criterionId: "data.deletion",
        title: "Deletion policy",
        text: "Soft-delete products into an Archive view with 30-day restore.",
        value: "Soft-delete with 30-day restore",
        status: "settled",
      },
    ];
    const options = [
      { id: "opt_instant_delete", label: "Delete permanently immediately", recommended: true },
      { id: "opt_soft_archive", label: "Archive item for 30 days before purge", recommended: false },
    ];
    const res = reconcileRecommendedOptions(options, settled, "catalog.delete_behavior");
    expect(res.reassigned).toBe(true);
    expect(res.reassignedFrom).toBe("opt_instant_delete");
    expect(res.reassignedTo).toBe("opt_soft_archive");
    expect(res.options.find((o) => o.id === "opt_soft_archive")?.recommended).toBe(true);
    expect(res.options.find((o) => o.id === "opt_instant_delete")?.recommended).toBe(false);
  });

  it("reassigns recommended option when default Stripe payments contradicts settled no-online-payments", () => {
    const settled = [
      {
        id: "DEC-2",
        criterionId: "payments.mode",
        title: "Payments",
        text: "No online payments; customers pay in person at studio pickup.",
        value: "No online payments",
        status: "settled",
      },
    ];
    const options = [
      { id: "opt_stripe", label: "Charge customers online via Stripe checkout", recommended: true },
      { id: "opt_pickup", label: "Track in-person studio pickup without online billing", recommended: false },
    ];
    const res = reconcileRecommendedOptions(options, settled, "orders.billing");
    expect(res.reassigned).toBe(true);
    expect(res.reassignedTo).toBe("opt_pickup");
  });

  it("leaves non-contradictory defaults untouched", () => {
    const settled = [
      {
        id: "DEC-3",
        criterionId: "product.audience",
        title: "Audience",
        text: "Local ceramics studio staff",
        value: "Local ceramics studio staff",
        status: "settled",
      },
    ];
    const options = [
      { id: "opt_clean", label: "Clean studio table layout", recommended: true },
      { id: "opt_dense", label: "Compact spreadsheet layout", recommended: false },
    ];
    const res = reconcileRecommendedOptions(options, settled, "ui.density");
    expect(res.reassigned).toBe(false);
    expect(res.options[0]?.recommended).toBe(true);
  });

  it("owner-simulator answers non-recommended rules deterministically instead of rubber-stamping defaults", () => {
    const delAns = answerDiscoveryQuestion(
      {
        criterionId: "data.deletion",
        text: "How should deleted catalog items behave?",
        options: [
          { id: "opt_hard", label: "Hard delete immediately", recommended: true },
          { id: "opt_archive", label: "Soft-delete archive with 30-day restore", recommended: false },
        ],
      },
      LOCALCRAFT_OWNER_SPEC,
    );
    expect(delAns.optionId).toBe("opt_archive");
    expect(delAns.ruleKey).toBe("deletionPolicy");

    const payAns = answerDiscoveryQuestion(
      {
        criterionId: "orders.payments",
        text: "Should customers pay online with Stripe?",
        options: [
          { id: "opt_stripe", label: "Stripe online checkout", recommended: true },
          { id: "opt_in_person", label: "No online payments, pay at pickup", recommended: false },
        ],
      },
      LOCALCRAFT_OWNER_SPEC,
    );
    expect(payAns.optionId).toBe("opt_in_person");
    expect(payAns.ruleKey).toBe("paymentsPolicy");

    const csvAns = answerDiscoveryQuestion({
      criterionId: "reports.csv",
      text: "What CSV delimiter should exports use?",
      options: [],
    });
    expect(csvAns.text).toContain(";");
    expect(csvAns.ruleKey).toBe("csvFormat");
  });
});
