// DOMPurify needs a real DOM, so the sanitiser runs in the test kit's Chromium with the same options MermaidView uses.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Page } from "playwright";
import { newPage, type TestPage } from "@ef-harness/test-kit";
import { MERMAID_SVG_SANITIZE_OPTIONS } from "../../src/canvas/MermaidView.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const PURIFY = path.resolve(here, "../../node_modules/dompurify/dist/purify.js");

let test: TestPage;
let page: Page;

beforeAll(async () => {
  test = await newPage();
  page = test.page;
  await page.setContent("<!doctype html><html><body></body></html>");
  await page.addScriptTag({ path: PURIFY });
});

afterAll(async () => {
  await test?.close();
});

function sanitizeInPage(svg: string): Promise<string> {
  return page.evaluate(
    ({ svg, options }) => (globalThis as unknown as { DOMPurify: { sanitize(s: string, o: object): string } }).DOMPurify.sanitize(svg, options),
    { svg, options: MERMAID_SVG_SANITIZE_OPTIONS },
  );
}

describe("Mermaid SVG sanitising (BUG-021)", () => {
  it("removes an img onerror payload smuggled into the SVG", async () => {
    const out = await sanitizeInPage(
      '<svg xmlns="http://www.w3.org/2000/svg"><foreignObject><img src=x onerror=alert(1)></foreignObject><text>ok</text></svg>',
    );
    expect(out).not.toContain("onerror");
    expect(out).not.toContain("<img");
    expect(out).toContain("<text>ok</text>");
  });

  it("removes script elements and inline event handlers from the SVG", async () => {
    const out = await sanitizeInPage(
      '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script><rect width="10" height="10" onclick="alert(3)"/></svg>',
    );
    expect(out).not.toContain("<script");
    expect(out).not.toContain("onload");
    expect(out).not.toContain("onclick");
    expect(out).toContain("<rect");
  });

  it("keeps ordinary Mermaid output intact", async () => {
    const out = await sanitizeInPage(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><g><path d="M0 0L10 10" fill="none"/></g></svg>',
    );
    expect(out).toContain('<path d="M0 0L10 10"');
  });
});
