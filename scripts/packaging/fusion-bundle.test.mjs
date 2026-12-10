// covers: AREA-RELEASE — branding scan, opencode fork patch kit self-check and version guard
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { applyForkPatches } from "../opencode-fork/apply-patches.mjs";
import { FORK_PATCHES } from "../opencode-fork/patches.mjs";
import { selfCheckPatchKit } from "../opencode-fork/verify-patches.mjs";
import { scanTextForLeftoverBranding } from "./branding-scan.mjs";
import { verifyFusionManifestCoverage, writeIntegrityManifest } from "./lib/integrity-manifest.mjs";

const tempDirs = [];

function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("branding-scan", () => {
  it("flags user-visible OpenCode strings and legacy opencode:// deep links", () => {
    const htmlViolations = scanTextForLeftoverBranding("<title>OpenCode</title>", "index.html");
    expect(htmlViolations.length).toBe(1);
    expect(htmlViolations[0].reason).toMatch(/leftover OpenCode branding/i);

    const nshViolations = scanTextForLeftoverBranding('MessageBox MB_OK "Install OpenCode Desktop"', "installer.nsh");
    expect(nshViolations.length).toBe(1);

    const schemeViolations = scanTextForLeftoverBranding('const url = "opencode://open";', "deep-link.ts");
    expect(schemeViolations.length).toBe(1);
    expect(schemeViolations[0].reason).toMatch(/ef-harness:\/\//);
  });

  it("allows MIT attribution, package identifiers, internal adapter names, and JS comments", () => {
    const licenseOk = scanTextForLeftoverBranding(
      "Built on OpenCode v2.4.5 (MIT License).",
      "THIRD_PARTY_LICENSES.md",
    );
    expect(licenseOk.length).toBe(0);

    const aboutOk = scanTextForLeftoverBranding(
      'const notice = "Built on OpenCode (MIT License, Anomaly Innovations)";',
      "about.ts",
    );
    expect(aboutOk.length).toBe(0);

    const codeOk = scanTextForLeftoverBranding(
      [
        '// OpenCode comment should be ignored',
        'import { plugin } from "@opencode/plugin";',
        'import { client } from "@ef-harness/opencode-plugin";',
        'const cfg = ".opencode/plugins/ef-harness";',
        'if (runtime === "opencode") console.log(opencodeAdapter);',
      ].join("\n"),
      "adapter.ts",
    );
    expect(codeOk.length).toBe(0);
  });
});

describe("opencode-fork patch kit F1-FN", () => {
  it("passes self-check for every patch in FORK_PATCHES", () => {
    const check = selfCheckPatchKit();
    expect(check.ok, check.issues.join("\n")).toBe(true);
    expect(check.count).toBe(FORK_PATCHES.length);
  });

  it("rejects mismatched OpenCode version unless --force is set", () => {
    const forkDir = makeTempDir("ef-opencode-mismatch-");
    fs.writeFileSync(path.join(forkDir, "package.json"), JSON.stringify({ name: "opencode", version: "1.9.0" }), "utf8");
    expect(() => applyForkPatches(forkDir)).toThrow(/Expected OpenCode 2\.4\.5/);
  });
});

describe("fusion integrity manifest", () => {
  it("rejects manifest missing fusion prefixes", () => {
    const dir = makeTempDir("ef-manifest-prefix-");
    fs.writeFileSync(path.join(dir, "dummy.txt"), "ok", "utf8");
    writeIntegrityManifest(dir, { mode: "unsigned-dev" });
    expect(() => verifyFusionManifestCoverage(dir)).toThrow(/missing required fusion prefixes/i);
  });
});
