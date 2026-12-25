// covers: AREA-EXEC — a page that would pull server code into the browser is found by following its imports
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "@ef-harness/test-kit/temp.js";
import { browserLeaks } from "../../src/execution/browser-split.js";

function app(files: Record<string, string>, dependencies: Record<string, string> = { vite: "5", react: "18" }): string {
  const root = tempDir("ef-split");
  for (const [file, text] of Object.entries({ "package.json": JSON.stringify({ devDependencies: dependencies }), ...files })) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
  return root;
}

const PAGE = "src/features/orderboard/ui/owner-orders-page.tsx";
const BAKERY = {
  [PAGE]: "import { useState } from 'react';\nimport { formatEuros } from '../../catalog';\nexport function OwnerOrdersPage() { return <p>{formatEuros(1)}</p>; }\n",
  "src/features/catalog/index.ts": "export { listProducts } from './product-store';\nexport {\n  formatEuros,\n} from './product-rules';\n",
  "src/features/catalog/product-store.ts": "import { randomUUID } from 'node:crypto';\nexport const listProducts = () => randomUUID();\n",
  "src/features/catalog/product-rules.ts": "export const formatEuros = (cents: number) => `${cents}`;\n",
};

describe("the line between browser and server", () => {
  it("names the whole chain and the file to import from", () => {
    const found = browserLeaks(app(BAKERY));
    expect(found).toContain("owner-orders-page.tsx -> catalog/index.ts -> product-store.ts -> node:crypto");
    expect(found).toContain("import { formatEuros } from src/features/catalog/product-rules.ts");
  });

  it("is quiet once the page imports the file that has it", () => {
    expect(browserLeaks(app({ ...BAKERY, [PAGE]: "import { formatEuros } from '../../catalog/product-rules';\n" }))).toBe("");
  });

  it.each([
    ["a type", "import type { Product } from '../../catalog';\nimport { type Other } from '../../catalog';\n", false],
    ["a dynamic import", "export const load = () => import('../../catalog');\n", true],
    ["a server package", "import Database from 'better-sqlite3';\n", true],
    ["a style sheet", "import './page.css';\n", false],
  ])("treats %s as it runs", (_what, page, leaks) => {
    expect(browserLeaks(app({ ...BAKERY, [PAGE]: page })) !== "").toBe(leaks);
  });

  it("reports only what a task changed, when told", () => {
    expect(browserLeaks(app(BAKERY), ["src/features/catalog/product-rules.ts"])).toBe("");
    expect(browserLeaks(app(BAKERY), ["src/features/catalog/index.ts"])).toContain("node:crypto");
  });

  it("says nothing about an app of another kind", () => {
    expect(browserLeaks(app(BAKERY, { next: "15" }))).toBe("");
  });
});
