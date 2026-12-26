// covers: AREA-UI — on the plan screen every heading stands clear of the text above it
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newPage, type TestPage } from "@ef-harness/test-kit";
import { Product } from "../../src/dashboard/PlanProduct.js";

const css = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../../src/dashboard/dashboard.css"), "utf8");

let test: TestPage;
beforeAll(async () => {
  test = await newPage();
}, 120_000);
afterAll(async () => {
  await test?.close();
});

describe("the plan summary", () => {
  it("leaves the same room above every heading but the first", async () => {
    const product = {
      version1: ["See breads and cakes", "Order for pickup"],
      later: [{ title: "Older orders", reason: "Today's orders are enough" }],
      assumptions: [{ text: "Prices are shown in euros", ifWrong: "" }],
      openPoints: [],
      changes: ["Taken out: Post news", "Stays: See breads and cakes"],
    };
    await test.page.setContent(`<style>${css}</style><div class="ef-dashboard">${renderToStaticMarkup(createElement(Product, { product }))}</div>`);
    const gaps = await test.page.evaluate(() => {
      const found = (globalThis as unknown as { document: { querySelectorAll(selector: string): Iterable<{ tagName: string; textContent: string; getBoundingClientRect(): { top: number; bottom: number } }> } }).document;
      const parts = [...found.querySelectorAll("h3, li")];
      return parts.flatMap((part, index) => (part.tagName === "H3" && index > 0 ? [[part.textContent, Math.round(part.getBoundingClientRect().top - parts[index - 1]!.getBoundingClientRect().bottom)]] : []));
    });
    expect(gaps.map(([title]) => title)).toEqual(["What version 1 does", "Comes later", "What EF assumed"]);
    for (const [title, gap] of gaps) expect(gap, String(title)).toBeGreaterThanOrEqual(12);
  });
});
