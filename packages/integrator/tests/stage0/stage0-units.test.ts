// covers: AREA-VERIFY — unions dependencies added on both sides and intersects ranges both changed
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { mergePackageManifests } from "../../src/stage0/manifest-merge.js";
import {
  BARREL_REGION_START,
  stripGeneratedRegion,
  synthesizeSharedFiles,
  writeSynthesizedFiles,
} from "../../src/stage0/shared-file-synthesizer.js";
import { auditWaveShape, microWaveDecision, planMicroWaves, sizingTierFor } from "../../src/stage0/wave-policy.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tempRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), "ef-stage0-int-"));
  roots.push(root);
  return root;
}

function write(root: string, rel: string, text: string): void {
  const full = path.join(root, ...rel.split("/"));
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, text, "utf8");
}

function read(root: string, rel: string): string {
  return readFileSync(path.join(root, ...rel.split("/")), "utf8");
}

function sidecar(taskId: string, extra: Record<string, unknown>): string {
  return JSON.stringify({
    schemaVersion: "ef-sidecar@1",
    taskId,
    packageRoot: "packages/app",
    barrelExports: [],
    dependencyRequests: [],
    routeOrRpcRegistrations: [],
    runtimeAssetGlobs: [],
    ...extra,
  });
}

describe("package.json three-way merge", () => {
  const base = JSON.stringify({ name: "app", version: "1.0.0", dependencies: { zod: "^3.0.0" } }, null, 2) + "\n";

  it("unions dependencies added on both sides and intersects ranges both changed", () => {
    const ours = JSON.stringify({ name: "app", version: "1.0.0", dependencies: { zod: "^3.0.0", chalk: "^5.0.0" } }, null, 2) + "\n";
    const theirs = JSON.stringify({ name: "app", version: "1.0.0", dependencies: { zod: "^3.0.0", stripe: "^17.5.0" } }, null, 2) + "\n";
    const merged = mergePackageManifests(base, ours, theirs);
    expect(merged.ok).toBe(true);
    if (!merged.ok) return;
    expect(JSON.parse(merged.text)).toEqual({
      name: "app",
      version: "1.0.0",
      dependencies: { chalk: "^5.0.0", stripe: "^17.5.0", zod: "^3.0.0" },
    });
    expect(merged.text.endsWith("\n")).toBe(true);
  });

  it("refuses non-dependency fields changed on both sides and disjoint ranges", () => {
    const ours = base.replace('"1.0.0"', '"1.1.0"');
    const theirs = base.replace('"1.0.0"', '"2.0.0"');
    expect(mergePackageManifests(base, ours, theirs)).toMatchObject({ ok: false });
    const a = base.replace('"^3.0.0"', '"^3.2.0"');
    const b = base.replace('"^3.0.0"', '"^4.0.0"');
    expect(mergePackageManifests(base, a, b)).toMatchObject({ ok: false });
  });
});

describe("KernelSharedFileSynthesizer", () => {
  function project(): string {
    const root = tempRoot();
    write(root, "packages/app/package.json", JSON.stringify({ name: "@acme/app", dependencies: { zod: "^3.0.0" } }, null, 2) + "\n");
    write(root, "packages/app/src/index.ts", 'export { handWritten } from "./hand.js";\n');
    return root;
  }

  it("rebuilds the barrel region, dependencies, registries and assets from sidecars, idempotently", () => {
    const root = project();
    write(root, ".harness/exports/task-2.json", sidecar("task-2", {
      barrelExports: [{ fromFile: "./billing/invoice.js", symbols: ["createInvoice"], typeOnlySymbols: ["Invoice"] }],
      dependencyRequests: [{ name: "stripe", requestedRange: "^17.5.0", scope: "dependencies" }],
      routeOrRpcRegistrations: [{ registryId: "http_api", key: "POST /invoices", importFile: "@acme/app", handlerSymbol: "createInvoice" }],
      runtimeAssetGlobs: ["templates/*.html"],
    }));
    write(root, ".harness/exports/task-1.json", sidecar("task-1", {
      barrelExports: [{ fromFile: "./auth/login.js", symbols: ["login", "handWritten"] }],
      dependencyRequests: [
        { name: "zod", requestedRange: "^3.2.0", scope: "dependencies" },
        { name: "vitest", requestedRange: "^2.0.0", scope: "devDependencies" },
      ],
    }));
    const planned = synthesizeSharedFiles(root);
    expect(planned.ok).toBe(true);
    expect(planned.dependenciesChanged).toBe(true);
    writeSynthesizedFiles(root, planned);
    const barrel = read(root, "packages/app/src/index.ts");
    expect(barrel).toBe(
      [
        'export { handWritten } from "./hand.js";',
        "",
        BARREL_REGION_START,
        'export { login } from "./auth/login.js";',
        'export { createInvoice } from "./billing/invoice.js";',
        'export type { Invoice } from "./billing/invoice.js";',
        "// </ef-sidecar-exports>",
        "",
      ].join("\n"),
    );
    expect(stripGeneratedRegion(barrel).trim()).toBe('export { handWritten } from "./hand.js";');
    const manifest = JSON.parse(read(root, "packages/app/package.json")) as Record<string, Record<string, string>>;
    expect(manifest.dependencies).toEqual({ stripe: "^17.5.0", zod: "^3.2.0" });
    expect(manifest.devDependencies).toEqual({ vitest: "^2.0.0" });
    expect(JSON.parse(read(root, ".harness/registries/http_api.json")).entries).toEqual([
      { key: "POST /invoices", importFile: "@acme/app", handlerSymbol: "createInvoice", taskId: "task-2" },
    ]);
    expect(JSON.parse(read(root, ".harness/registries/runtime-assets.json")).packages).toEqual({ "packages/app": ["templates/*.html"] });
    const again = synthesizeSharedFiles(root);
    expect(again.ok).toBe(true);
    expect(again.files).toEqual([]);
  });

  it("reports symbol collisions, disjoint ranges and registry key clashes without writing", () => {
    const root = project();
    write(root, ".harness/exports/a.json", sidecar("a", {
      barrelExports: [{ fromFile: "./a.js", symbols: ["shared"] }],
      dependencyRequests: [{ name: "zod", requestedRange: "^4.0.0", scope: "dependencies" }],
      routeOrRpcRegistrations: [{ registryId: "rpc", key: "build.stop", importFile: "./a.js", handlerSymbol: "stopA" }],
    }));
    write(root, ".harness/exports/b.json", sidecar("b", {
      barrelExports: [{ fromFile: "./b.js", symbols: ["shared"] }],
      routeOrRpcRegistrations: [{ registryId: "rpc", key: "build.stop", importFile: "./b.js", handlerSymbol: "stopB" }],
    }));
    const planned = synthesizeSharedFiles(root);
    expect(planned.ok).toBe(false);
    expect(planned.conflicts.map((item) => item.kind).sort()).toEqual(["dependency_range", "registry_key", "symbol_collision"]);
    expect(() => writeSynthesizedFiles(root, planned)).toThrow(/conflict/);
  });
});

describe("wave policy", () => {
  it("picks the sizing tier and the unlanded-branch limit", () => {
    expect(sizingTierFor({ branches: 3, packages: 1 })).toBe("S");
    expect(sizingTierFor({ branches: 12, packages: 4 })).toBe("M");
    expect(sizingTierFor({ branches: 40, packages: 2 })).toBe("L");
    expect(microWaveDecision(4, "M")).toMatchObject({ mayDispatch: true, landFirst: false, limit: 5 });
    expect(microWaveDecision(5, "M")).toMatchObject({ mayDispatch: false, landFirst: true });
    expect(microWaveDecision(3, "S")).toMatchObject({ mayDispatch: false });
  });

  it("slices a graph into dependency-respecting micro-waves and rejects cycles", () => {
    const waves = planMicroWaves(
      [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d", dependsOn: ["a"] }, { id: "e", dependsOn: ["d"] }],
      2,
    );
    expect(waves).toEqual([["a", "b"], ["c", "d"], ["e"]]);
    expect(() => planMicroWaves([{ id: "x", dependsOn: ["y"] }, { id: "y", dependsOn: ["x"] }], 3)).toThrow(/cycle/);
  });

  it("flags shared files between parallel tasks and contract files written inside a wave", () => {
    const report = auditWaveShape([
      { id: "T1", wave: 1, writeScope: ["packages/steer/src/router.ts", "packages/steer/src/queue.ts", "packages/steer/src/types.ts"] },
      { id: "T2", wave: 1, writeScope: ["packages/steer/src/router.ts", "packages/steer/src/queue.ts"] },
      { id: "T3", wave: 1, writeScope: ["packages/ui/src/**"] },
      { id: "T4", wave: 1, writeScope: ["packages/ui/src/button.tsx"] },
      { id: "T5", wave: 2, writeScope: ["schema/state.sql"] },
    ]);
    const kinds = report.findings.map((finding) => `${finding.kind}:${finding.taskIds.join("+")}`);
    expect(kinds).toEqual(["shared_files_fuse:T1+T2", "shared_file_chain:T3+T4", "unfrozen_contract:T1"]);
    expect(report.freezeProposals).toEqual([{ wave: 1, contractPaths: ["packages/steer/src/types.ts"], fromTaskIds: ["T1"] }]);
  });
});
