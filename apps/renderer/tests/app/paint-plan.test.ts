import { describe, expect, it } from "vitest";
import { preserveKeys, preserveSlotSelector, shouldRepaint } from "../../src/app/paint-plan.js";

describe("paint policy", () => {
  it("skips a repaint when the markup is unchanged", () => {
    const html = "<div id=\"single-app-shell\">ready</div>";
    expect(shouldRepaint(html, html)).toBe(false);
    expect(shouldRepaint(html, `${html} `)).toBe(true);
  });

  it("collects every live surface that must survive a repaint, without duplicates", () => {
    const html = [
      '<div data-preserve-keep="canvas"></div>',
      '<div data-preserve-keep="office"></div>',
      '<div data-preserve-keep="canvas"></div>',
      '<div data-preserve-keep=""></div>',
    ].join("");
    expect(preserveKeys(html)).toEqual(["canvas", "office"]);
  });

  it("returns no live surfaces for a plain page", () => {
    expect(preserveKeys("<div id=\"single-app-shell\"></div>")).toEqual([]);
  });

  it("builds the slot selector for a key", () => {
    expect(preserveSlotSelector("canvas")).toBe('[data-preserve-slot="canvas"]');
  });
});
