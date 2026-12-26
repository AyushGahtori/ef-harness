// covers: AREA-PLAN — pages run in the browser: they get the file that has each thing, and no index hands out pages
import { describe, expect, it } from "vitest";
import { buildingBlocks, sidesOf } from "../../src/phase0/handlers.js";
import { browserImports, fileSides, sideMisfits, withoutPagesInIndex } from "../../src/task-author/sides.js";
import type { TaskDetail } from "../../src/task-author/index.js";

const task = (id: string, file: string, exports: string[], dependsOn: string[] = []) => ({ id, writeScope: [file], exports, dependsOn });
const PLAN = [
  task("store", "src/features/catalog/product-store.ts", ["listProducts", "formatEuros"]),
  task("rules", "src/features/catalog/product-rules.ts", ["validatePrice"]),
  task("shop", "src/features/catalog/ui/shop-page.tsx", ["ShopPage"], ["rules"]),
  task("catalog", "src/features/catalog/index.ts", ["listProducts", "formatEuros", "validatePrice", "ShopPage"], ["store", "rules", "shop"]),
  task("orders", "src/features/orderboard/ui/owner-orders-page.tsx", ["OwnerOrdersPage"], ["catalog"]),
];

describe("which side a planned file is on", () => {
  it("tells pages, server files and shared files apart", () => {
    const sides = fileSides(PLAN);
    expect(Object.fromEntries(sides)).toMatchObject({
      "src/features/catalog/product-store.ts": "server",
      "src/features/catalog/product-rules.ts": "shared",
      "src/features/catalog/ui/shop-page.tsx": "browser",
      "src/features/catalog/index.ts": "server",
    });
  });

  it("gives a page the writer's own file, not the index", () => {
    const taken = browserImports(PLAN, "orders");
    expect(taken).toContainEqual({ name: "validatePrice", from: "src/features/catalog/product-rules.ts", side: "shared" });
    expect(taken).toContainEqual({ name: "formatEuros", from: "src/features/catalog/product-store.ts", side: "server" });
    expect(browserImports(PLAN, "store")).toEqual([]);
  });

  const detail = (kinds: [string, string][], step: string) => ({ exports: kinds.map(([name, kind]) => ({ name, kind, signature: `${name}()` })), scope_steps: [{ title: "s", file: "f", detail: step }] }) as unknown as TaskDetail;

  it("reports a page in an index and a helper taken from a server file, and takes the page out", () => {
    const index = detail([["listProducts", "function"], ["ShopPage", "component"]], "Re-export ShopPage from the page.");
    expect(sideMisfits(PLAN, "catalog", index).join(" ")).toContain("exports the page ShopPage");
    expect(withoutPagesInIndex(PLAN, "catalog", index).exports.map((one) => one.name)).toEqual(["listProducts"]);
    expect(withoutPagesInIndex(PLAN, "catalog", index).scope_steps[0]!.detail).toContain("its own file");
    expect(sideMisfits(PLAN, "orders", detail([], "Import formatEuros from the catalog.")).join(" ")).toContain("product-store.ts");
    expect(sideMisfits(PLAN, "orders", detail([], "Show the orders."))).toEqual([]);
  });

  it("knows a server file by a plain name, by what it answers, and by what it builds on", () => {
    const plan = [
      task("store", "src/features/stock/store.ts", ["openStock"]),
      task("change", "src/features/stock/count-change.ts", ["takeOne"], ["store"]),
      task("api", "src/features/stock/take-one-api.ts", ["POST", "readCount"], ["change"]),
      task("alone", "src/features/stock/ping.ts", ["GET"]),
      task("page", "src/features/stock/ui/part-page.tsx", ["PartPage"], ["change"]),
    ];
    const sides = fileSides(plan);
    for (const name of ["store", "count-change", "take-one-api", "ping"]) expect(sides.get(`src/features/stock/${name}.ts`), name).toBe("server");
    expect(browserImports(plan, "page")).toEqual([{ name: "takeOne", from: "src/features/stock/count-change.ts", side: "server" }]);
  });

  it("says the rule of the stack", () => {
    expect(sidesOf("web_saas", "Vite React SQLite")).toBe("vite");
    expect(sidesOf("web_saas", "Next.js React")).toBe("next");
    expect(sidesOf("web_saas", "Node, SQLite")).toBeNull();
    expect(sidesOf("brownfield", "Vite React")).toBeNull();
    expect(buildingBlocks({ database: false, routes: false, sides: "next" }).join()).toContain("use client");
  });
});

describe("a step that does more than export a page", () => {
  it("is kept, with the sentence added", () => {
    const work = "Export POST which saves the order that ShopPage sends, and rejects an empty name with status 400.";
    const detail = { exports: [{ name: "ShopPage", kind: "component", signature: "ShopPage()" }, { name: "POST", kind: "function", signature: "POST()" }], scope_steps: [{ title: "Handler", file: "f", detail: work }] } as unknown as TaskDetail;
    expect(withoutPagesInIndex(PLAN, "catalog", detail).scope_steps[0]).toEqual({ title: "Handler", file: "f", detail: `${work} Export no page here: the page table imports each page from its own file.` });
  });
});
