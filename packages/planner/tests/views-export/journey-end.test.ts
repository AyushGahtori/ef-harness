// covers: AREA-PLAN — the last wiring check looks at what the journey's last steps changed
import { describe, expect, it } from "vitest";
import { journeyEnd } from "../../src/views-export/gold-plans/journey-end.js";

describe("the end of a journey", () => {
  it("asserts what the last steps show, after naming what was done", () => {
    const end = journeyEnd([
      { do: "goto", path: "/owner/orders" },
      { do: "expectText", text: "Orders" },
      { do: "click", target: "role=button[name='Mark ready']" },
      { do: "expectText", text: "Ready" },
      { do: "expectNoText", text: "New" },
    ])!;
    expect(end.input).toContain("click role=button[name='Mark ready']");
    expect(end.expected).toBe('"Ready", no longer "New"');
    expect(end.assertion).toBe('await expect(page.getByText("Ready").first()).toBeVisible(); await expect(page.getByText("New")).toHaveCount(0)');
    expect(end.assertion).not.toContain("main");
  });

  it("reads an answer of a request, and looks back past a trailing action", () => {
    const end = journeyEnd([{ do: "request", method: "POST", path: "/api/orders", body: "{}" }, { do: "expectStatus", status: 201 }, { do: "reload" }])!;
    expect(end.assertion).toBe("expect(response.status()).toBe(201)");
  });

  it("has nothing to say for a journey that looks at nothing", () => {
    expect(journeyEnd([{ do: "goto", path: "/" }])).toBeNull();
    expect(journeyEnd(undefined)).toBeNull();
  });
});
