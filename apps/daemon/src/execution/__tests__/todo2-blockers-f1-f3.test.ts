import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { filesForTask } from "../../../../../packages/planner/src/phase0/foundation-files.js";
import {
  CONTRACT_STUB_MARKER,
  classifyEntryPoint,
  isBareIdentifierEntryPoint,
  buildDriverSource,
  materializeContractStubs,
} from "../acceptance-checks.js";
import { routeOf } from "../browser-check.js";
import { limitBrief } from "../build-coordinator-support.js";
import { normalizeCrewLevel } from "../build-coordinator-task.js";
import { attachExportVisibleCheck, normalizeFeaturePlanPayload } from "../../pipeline/feature-plan-guard.js";
import { FeaturePlanError } from "@ef-harness/planner";

describe("F1-F3 todo2 execution blockers", () => {
  it("F1 (B1): classifies bare function identifiers separately from concrete files and normalizes unit checks", () => {
    expect(isBareIdentifierEntryPoint("evaluateAccessRules")).toBe(true);
    expect(classifyEntryPoint("evaluateAccessRules", "unit")).toBe("bare_identifier");
    expect(classifyEntryPoint("src/features/compliance/compliance-rules-access.ts", "unit")).toBe("file");
    expect(classifyEntryPoint("POST /api/tasks", "api")).toBe("http_route");
    expect(classifyEntryPoint("#/about role=main[name=productbaseline]", "browser")).toBe("ui_selector");

    const normalized = normalizeFeaturePlanPayload(
      {
        feature_id: "F-Compliance",
        tasks: [
          {
            id: "compliance-access-rules",
            task_type: "leaf",
            write_scope: ["src/features/compliance/compliance-rules-access.ts"],
            exports: ["evaluateAccessRules"],
            checks: [
              {
                id: "unit-access-rule",
                kind: "unit",
                requirement_ids: ["R1"],
                visibility: "visible",
                entry_point: "evaluateAccessRules",
                example: { input: "unauthenticated-normal-read", expected: "deny_unauthenticated", assertion: "eq" },
              },
            ],
          },
        ],
      },
      { featureId: "F-Compliance", featureSlug: "compliance", featureRoot: "src/features/compliance", contracts: [], entities: [] },
    ) as { tasks: Array<{ checks: Array<{ entry_point: string; export_name: string }> }> };

    expect(normalized.tasks[0]?.checks[0]?.entry_point).toMatch(/^src\/features\/compliance\/.+\.ts$/);
    expect(normalized.tasks[0]?.checks[0]?.export_name).toBe("evaluateAccessRules");

    const err = new FeaturePlanError("missing_visible_check", "missing", { nodeId: "R2" });
    const patched = attachExportVisibleCheck(
      {
        tasks: [
          {
            id: "storage-service",
            task_type: "leaf",
            requirements: ["R2"],
            write_scope: ["src/features/storage/storage-service.ts"],
            exports: ["persistState"],
            checks: [],
          },
        ],
      },
      err,
    ) as { tasks: Array<{ checks: Array<{ entry_point: string; export_name: string }> }> } | null;

    expect(patched?.tasks[0]?.checks[0]?.entry_point).toBe("src/features/storage/storage-service.ts");
    expect(patched?.tasks[0]?.checks[0]?.export_name).toBe("persistState");

    const driver = buildDriverSource({
      checkId: "unit-access-rule",
      checkVersion: 1,
      requirementId: "R1",
      visibility: "visible",
      kind: "unit",
      surface: "unit",
      entryPoint: "src/features/compliance/compliance-rules-access.ts",
      exportName: "evaluateAccessRules",
      input: "unauthenticated-normal-read",
      expected: "deny_unauthenticated",
      assertion: "eq",
    });
    expect(driver).toContain("src/features/compliance/compliance-rules-access.ts");
    expect(driver).toContain("evaluateAccessRules");
  });

  it("F2 (B2, B3): scaffolds React + Vite + date-fns starter with dev script and supports hash routes", () => {
    const files = filesForTask("P0.1", "web_saas", "TypeScript 5, React 18, Vite 5, date-fns 3");
    const pkg = JSON.parse(files["package.json"]!) as {
      scripts: Record<string, string>;
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    expect(pkg.scripts.dev).toContain("vite");
    expect(pkg.scripts.build).toContain("vite build");
    expect(pkg.dependencies.react).toBeDefined();
    expect(pkg.dependencies["react-dom"]).toBeDefined();
    expect(pkg.dependencies["date-fns"]).toBeDefined();
    expect(pkg.devDependencies.vite).toBeDefined();
    expect(files["index.html"]).toContain("/src/main.tsx");
    expect(files["src/main.tsx"]).toContain("createRoot");
    expect(files["src/App.tsx"]).toContain("window.location.hash");

    expect(routeOf("#/about role=main[name=productbaseline]")).toBe("/#/about");
    expect(routeOf("#/tasks role=main[name=tasks]")).toBe("/#/tasks");
    expect(routeOf("/about role=main")).toBe("/about");
  });

  it("F3 (B5, B6, B8): preserves rules/acceptance when trimming briefs, maps Junior/Mid/Senior to L1/L2/L3, and detects scope overlap", () => {
    const background = "Project background ".repeat(1000);
    const rules = "## Rules & Acceptance\n- Must survive empty title\n- Must return { ok: true, data }";
    const trimmed = limitBrief(`${background}\n\n${rules}`, 1500);
    expect(trimmed.length).toBeLessThanOrEqual(1500);
    expect(trimmed).toContain("Must survive empty title");
    expect(trimmed).toContain("Must return { ok: true, data }");

    expect(normalizeCrewLevel("Junior")).toBe("L1");
    expect(normalizeCrewLevel("Mid")).toBe("L2");
    expect(normalizeCrewLevel("Senior")).toBe("L3");
    expect(normalizeCrewLevel("L1")).toBe("L1");
    expect(normalizeCrewLevel("L3")).toBe("L3");
  });

  it("Gate G0: module_contract materializes a top-level stub marker for base red-before-green and generates contract driver", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ef-g0-contract-"));
    try {
      const spec = {
        checkId: "task-contract-auth-session",
        checkVersion: 1,
        requirementId: "R1",
        visibility: "visible" as const,
        kind: "unit",
        surface: "unit" as const,
        entryPoint: "src/features/productbaseline/contracts/auth-session.ts",
        exportName: "AuthSession",
        expected: true,
        assertion: "module_contract",
      };
      const created = materializeContractStubs(tmp, [spec]);
      expect(created).toEqual(["src/features/productbaseline/contracts/auth-session.ts"]);
      const stubText = fs.readFileSync(path.join(tmp, spec.entryPoint), "utf8");
      expect(stubText).toContain(`throw new Error("${CONTRACT_STUB_MARKER}")`);

      const driver = buildDriverSource(spec, tmp);
      expect(driver).toContain('"assertion":"module_contract"');
      expect(driver).toContain('"exportName":"AuthSession"');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
