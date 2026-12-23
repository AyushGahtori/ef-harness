// covers: AREA-VERIFIER — the stand-ins written for red-before-green hold every export the checks of one file name
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "@ef-harness/test-kit";
import { materializeContractStubs, type AcceptanceCheckSpec } from "../../src/execution/acceptance-checks.js";

const check = (checkId: string, exportName: string, assertion = "equals"): AcceptanceCheckSpec => ({
  checkId,
  checkVersion: 1,
  requirementId: "r",
  visibility: "visible",
  kind: "unit",
  surface: "unit",
  entryPoint: "src/store.ts",
  exportName,
  expected: 1,
  assertion,
});

describe("contract stubs", () => {
  it("writes both exports when two checks share a new file", () => {
    const root = tempDir("ef-stubs");
    expect(materializeContractStubs(root, [check("a", "loadNotes"), check("b", "saveNotes"), check("c", "loadNotes")])).toEqual(["src/store.ts"]);
    const written = fs.readFileSync(path.join(root, "src", "store.ts"), "utf8");
    expect(written.match(/export function \w+/g)).toEqual(["export function loadNotes", "export function saveNotes"]);
    expect(written).toContain("export default loadNotes;");
  });

  it("leaves a plain throw for a check that only looks for the export", () => {
    const root = tempDir("ef-stubs");
    materializeContractStubs(root, [check("a", "loadNotes", "module_contract")]);
    expect(fs.readFileSync(path.join(root, "src", "store.ts"), "utf8")).not.toContain("export");
  });
});
