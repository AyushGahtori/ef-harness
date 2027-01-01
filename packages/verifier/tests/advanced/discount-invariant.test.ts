// covers: AREA-AUDIT — a total that rises with the discount is named, and only then
import { describe, expect, it } from "vitest";
import { discountOptions, discountProbes, totalRaisedByDiscount } from "../../src/index.js";

describe("the discount invariant", () => {
  it("takes shares only: an amount off may be kept below zero", () => {
    expect(discountOptions("options.discountPct; options.discount_percent; discountRate; discountCents; discount; discountCode")).toEqual(["discountPct", "discount_percent", "discountRate"]);
  });

  it("calls the example again with none, some and much discount", () => {
    const [probe] = discountProbes("options.discountPct", [[1], { taxPct: 10 }]);
    expect(probe?.args.map((call) => call[1])).toEqual([0, 10, 50].map((discountPct) => ({ taxPct: 10, discountPct })));
    expect(discountProbes("options.discountPct", [500, 10])).toEqual([]);
  });

  it("names a total that rises each time", () => {
    expect(totalRaisedByDiscount([{ totalCents: 100 }, { totalCents: 110 }, { totalCents: 150 }], "quote")).toEqual({ name: "totalCents", values: [100, 110, 150] });
    expect(totalRaisedByDiscount([100, 110, 150], "invoiceTotal")?.name).toBe("invoiceTotal");
  });

  it("says nothing when a total falls, rises only once, or is not money owed", () => {
    expect(totalRaisedByDiscount([{ total: 100 }, { total: 90 }, { total: 50 }], "quote")).toBeNull();
    // Free delivery lost between none and some, then cheaper again.
    expect(totalRaisedByDiscount([{ total: 5200 }, { total: 5280 }, { total: 3200 }], "quote")).toBeNull();
    expect(totalRaisedByDiscount([0, 1, 2].map((n) => ({ totalDiscount: n, totalSavings: n, subtotal: n, totalTax: n })), "quote")).toBeNull();
    expect(totalRaisedByDiscount([0, 10, 50], "discountFor")).toBeNull();
    expect(totalRaisedByDiscount([null, null, null], "total")).toBeNull();
  });
});
