// covers: AREA-PLAN — the plan files are the same whether the architect's draft file is still there or not
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { renderGoldPlanPack } from "../../src/views-export/gold-plans/index.js";
import type { GoldPlanInput } from "../../src/views-export/gold-plans/types.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const draft = {
  stack: [{ name: "React", version: "18", boundary: "the pages, in the browser" }, { name: "Vite", version: "5", boundary: "serves and builds them" }],
  topology: { directories: ["src/shop"], packages: [{ name: "app", path: ".", runtime: "node" }] },
  conventions: ["Amounts are whole cents."],
  error_envelope: "{ error: { code, message } }",
  response_convention: "JSON",
};
const node = (id: string, fields: Record<string, unknown>, more: Record<string, unknown> = {}) => ({ id, kind: "arch_node", title: id, text: "", status: "active", fields, ...more });
const nodes = [
  node("stack:react", { arch_role: "stack", version: "18", boundary: "the pages, in the browser" }, { title: "React" }),
  node("stack:vite", { arch_role: "stack", version: "5", boundary: "serves and builds them" }, { title: "Vite" }),
  node("arch:topology", { arch_role: "topology", directories: ["src/shop"], packages: draft.topology.packages }),
  node("arch:conventions", { arch_role: "convention", conventions: draft.conventions, error_envelope: draft.error_envelope, response_convention: "JSON" }),
  node("screen:home", { arch_role: "screen", route: "/", name: "Home", purpose: "The products", calls: [], states: [], owner: "F-Shop" }),
  node("screen:orders", { arch_role: "screen", route: "/orders", name: "Orders", purpose: "The orders", calls: [], states: [], owner: "F-Shop" }),
];

function pack(withDraft: unknown): Record<string, string> {
  const row = (id: string, taskType: string, more: Record<string, unknown> = {}) => ({ id, goal: `Build ${id}`, level: "Mid", writeScope: [`src/shop/${id}.tsx`], dependsOn: [], taskType, checks: [], ...more });
  const input = {
    nodes,
    draft: withDraft,
    tasks: [],
    featurePlans: [{ featureId: "F-Shop", tasks: [row("page", "leaf")], integration: row("shop-integration", "feature_integration", { dependsOn: ["page"] }) }],
    masterPlan: { planId: "p", projectKind: "web_saas", currency: "usd", currencyCode: "USD", capabilities: {}, omittedPhase0: [], walkingSkeletonFeatureId: "F-Shop", completionWave: { index: 2, featureIds: [] }, waves: [], features: [{ id: "F-Shop", title: "Shop", dependsOn: [] }], phase0: [{ id: "P0.1", title: "Set up", stage: "phase0", dependsOn: [], level: "Mid", writeScope: ["src/main.tsx"], steps: [], expectedOutputs: [], refs: [] }] },
  } as unknown as GoldPlanInput;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-draft-gone-"));
  dirs.push(dir);
  const files = renderGoldPlanPack(dir, input);
  return Object.fromEntries(files.map((file) => [path.relative(dir, path.resolve(dir, file)), fs.readFileSync(path.resolve(dir, file), "utf8")]));
}

describe("the plan pack without the draft file", () => {
  it("is the pack made with it, stack, pages and repository layout included", () => {
    const gone = pack(undefined);
    expect(gone).toEqual(pack(draft));
    expect(gone["ARCHITECTURE.md"]).toContain("## Browser and server");
    expect(gone["ARCHITECTURE.md"]).toContain("How people get around");
  });
});
