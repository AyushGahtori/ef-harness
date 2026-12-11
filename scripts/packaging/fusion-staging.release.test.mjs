// covers: AREA-RELEASE — staged fusion resources pass the integrity manifest and auditFusionBundle, and a tampered file or a stub ef-cli fails
// Release tier: needs the built renderer and opencode-plugin (pnpm fused:build) and copies the node binary as a stand-in ef-cli.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { runBrandingScan } from "./branding-scan.mjs";
import { auditFusionBundle, auditFusionResources } from "./lib/asar-audit.mjs";
import { stageFusionResources } from "./lib/fusion-staging.mjs";
import { IntegrityManifestError, verifyFusionManifestCoverage } from "./lib/integrity-manifest.mjs";
import { repoRoot } from "./lib/paths.mjs";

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

describe("fusion staging, integrity manifest, and asar-audit (release)", () => {
  it("stages real fusion resources, verifies integrity manifest, and passes auditFusionBundle", async () => {
    const rendererDist = path.join(repoRoot(), "apps", "renderer", "dist", "app", "index.html");
    const pluginDist = path.join(repoRoot(), "apps", "opencode-plugin", "dist", "gui-experimental.cjs");
    expect(fs.existsSync(rendererDist), `missing built renderer at ${rendererDist}`).toBeTruthy();
    expect(fs.existsSync(pluginDist), `missing built opencode-plugin at ${pluginDist}`).toBeTruthy();

    const appRoot = makeTempDir("ef-fusion-app-");
    const resourcesRoot = path.join(appRoot, "resources");

    const staged = await stageFusionResources(resourcesRoot, { mode: "unsigned-dev" });
    expect(staged.nodeInfo.version).toMatch(/^v24\./);
    expect(staged.daemonInfo.sizeBytes > 1024).toBeTruthy();
    expect(staged.daemonInfo.nativeCount >= 1).toBeTruthy();

    // THIRD_PARTY_LICENSES.md comes from staging itself (the verified F8 notice from the fork clone), so the audit below
    // checks the staged tree the product produces. The packing config must still ship the same file to the packed app.
    const forkRoot = path.resolve(repoRoot(), "..", "ef-harness-app");
    const packConfig = path.join(forkRoot, "packages", "desktop", "electron-builder.config.ts");
    expect(fs.readFileSync(packConfig, "utf8")).toMatch(/from: "resources\/"[^\n]*"THIRD_PARTY_LICENSES\.md"/);

    // Stage real ef-cli(.exe) binary (using real Node binary > 1 MB) for full bundle audit
    const cliName = process.platform === "win32" ? "ef-cli.exe" : "ef-cli";
    const cliPath = path.join(appRoot, cliName);
    fs.copyFileSync(process.execPath, cliPath);

    const manifestCheck = verifyFusionManifestCoverage(resourcesRoot);
    expect(manifestCheck.ok).toBe(true);
    expect(manifestCheck.percent).toBe(100);

    const audit = auditFusionBundle(appRoot, { requireCli: true });
    expect(audit.ok, audit.issues.join("\n")).toBe(true);

    // Negative test: tampering with a staged file must fail integrity verification
    const pluginServer = path.join(resourcesRoot, "plugins", "ef-harness", "dist", "server.js");
    fs.appendFileSync(pluginServer, "\n// tampered\n", "utf8");
    expect(() => verifyFusionManifestCoverage(resourcesRoot)).toThrow(IntegrityManifestError);

    // Negative test: stub marker in ef-cli fails auditFusionResources
    fs.writeFileSync(cliPath, "MZEFHARNESS-STUB", "utf8");
    const stubAudit = auditFusionResources(resourcesRoot, { requireCli: true, verifyIntegrity: false });
    expect(stubAudit.ok).toBe(false);
    expect(stubAudit.issues.some((issue) => /ef-cli/.test(issue))).toBeTruthy();
  });
});

describe("repo-wide branding scan (release)", () => {
  it("passes on repo desktop build and plugin GUI sources", () => {
    const res = runBrandingScan();
    expect(res.ok, JSON.stringify(res.violations, null, 2)).toBe(true);
    expect(res.scannedFiles > 0).toBeTruthy();
  });
});
