// covers: AREA-BUILD — which lines EF removes by itself when a feature is taken out, and when it asks for help instead
import { describe, expect, it } from "vitest";
import { cutReferences } from "../../src/execution/take-out.js";

const files = new Set(["src/server.ts", "src/App.tsx", "src/news/page.ts", "src/news/NewsPage.tsx", "src/shop/page.ts"]);
const gone = new Set(["src/news/page.ts", "src/news/NewsPage.tsx"]);
const cut = (file: string, text: string) => cutReferences(file, text, gone, files, new Set());

describe("what points at a removed file", () => {
  it("removes imports, routes, pages and menu entries that are whole lines", () => {
    const found = cut(
      "src/server.ts",
      `import { newsList, newsPage } from "./news/page.ts";
import { shopPage } from "./shop/page.ts";
export const routes = [
  { method: "GET", path: "/api/news", handler: newsList },
];
export const pages = {
  "/news": newsPage,
  "/shop": shopPage,
};
export const menu = [
  { href: "/news", words: "News" },
  { href: "/shop", words: "Shop" },
];
`,
    );
    expect(found.clean).toBe(true);
    expect(found.text).not.toMatch(/news/i);
    expect(found.text).toContain('"/shop": shopPage,');
    expect(found.text).toContain('{ href: "/shop", words: "Shop" },');
    expect(found.routes.sort()).toEqual(["/api/news", "/news"]);
  });

  it("removes a page drawn on a line of its own", () => {
    const found = cut("src/App.tsx", 'import { NewsPage } from "./news/NewsPage.tsx";\nif (path === "/news") return <NewsPage />;\nreturn <Shop />;\n');
    expect(found).toMatchObject({ clean: true, text: "return <Shop />;\n" });
  });

  it.each([
    ['import { NewsPage } from "./news/NewsPage.tsx";\n      {path === "/news" ? <NewsPage /> : <Shop />}\n'],
    ['import { newsPage } from "./news/page.ts";\nimport { shopPage } from "./shop/page.ts";\n  return shopPage() + newsPage();\n'],
    ['import { NewsPage } from "./news/NewsPage.tsx";\nimport { Shop } from "./shop/page.ts";\n      <Shop Footer={NewsPage} />\n'],
    ['const News = lazy(() => import("./news/NewsPage.tsx"));\n'],
    ['export * from "./news/page.ts";\n'],
  ])("leaves a use it cannot judge to the AI: %s", (text) => {
    expect(cut("src/App.tsx", text).clean).toBe(false);
  });
});
