import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { applyForkPatches } from "../opencode-fork/apply-patches.mjs";
import { selfCheckPatchKit, verifyForkPatches } from "../opencode-fork/verify-patches.mjs";
import {
  runBrandingScan,
  scanDirectoryForBranding,
  scanTextForLeftoverBranding,
} from "./branding-scan.mjs";
import { auditFusionBundle, auditFusionResources } from "./lib/asar-audit.mjs";
import { stageFusionResources } from "./lib/fusion-staging.mjs";
import {
  IntegrityManifestError,
  verifyFusionManifestCoverage,
  writeIntegrityManifest,
} from "./lib/integrity-manifest.mjs";
import { repoRoot } from "./lib/paths.mjs";

const tempDirs = [];

function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

after(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("branding-scan", () => {
  it("flags user-visible OpenCode strings and legacy opencode:// deep links", () => {
    const htmlViolations = scanTextForLeftoverBranding("<title>OpenCode</title>", "index.html");
    assert.equal(htmlViolations.length, 1);
    assert.match(htmlViolations[0].reason, /leftover OpenCode branding/i);

    const nshViolations = scanTextForLeftoverBranding('MessageBox MB_OK "Install OpenCode Desktop"', "installer.nsh");
    assert.equal(nshViolations.length, 1);

    const schemeViolations = scanTextForLeftoverBranding('const url = "opencode://open";', "deep-link.ts");
    assert.equal(schemeViolations.length, 1);
    assert.match(schemeViolations[0].reason, /ef-harness:\/\//);
  });

  it("allows MIT attribution, package identifiers, internal adapter names, and JS comments", () => {
    const licenseOk = scanTextForLeftoverBranding(
      "Built on OpenCode v2.4.5 (MIT License).",
      "THIRD_PARTY_LICENSES.md",
    );
    assert.equal(licenseOk.length, 0);

    const aboutOk = scanTextForLeftoverBranding(
      'const notice = "Built on OpenCode (MIT License, Anomaly Innovations)";',
      "about.ts",
    );
    assert.equal(aboutOk.length, 0);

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
    assert.equal(codeOk.length, 0);
  });

  it("passes on repo desktop build and plugin GUI sources", () => {
    const res = runBrandingScan();
    assert.equal(res.ok, true, JSON.stringify(res.violations, null, 2));
    assert.ok(res.scannedFiles > 0);
  });
});

describe("opencode-fork patch kit F1-F10", () => {
  it("passes self-check for all 10 patches", () => {
    const check = selfCheckPatchKit();
    assert.equal(check.ok, true, check.issues.join("\n"));
    assert.equal(check.count, 10);
  });

  it("applies F1-F10 to a v2.4.5 tree, verifies cleanly, and is idempotent", () => {
    const forkDir = makeTempDir("ef-opencode-fork-");
    fs.writeFileSync(path.join(forkDir, "package.json"), JSON.stringify({ name: "ef-harness-app", version: "2.4.5" }), "utf8");

    const files = {
      "packages/opencode/src/global/index.ts": 'export const Global = (() => { const app = "opencode"; return { app }; })();\n',
      "packages/desktop/src/identity.ts": 'export const DESKTOP_IDENTITY = { appName: "OpenCode", appId: "ai.opencode.desktop" };\n',
      "packages/desktop/electron-builder.config.ts": 'export default { appId: "ai.opencode.desktop", productName: "OpenCode", executableName: "OpenCode", electronFuses: { runAsNode: true } };\n',
      "packages/opencode/script/build.ts": 'export const build = { outfile: "opencode", name: "opencode.exe" };\n',
      "packages/desktop/src/deep-link.ts": 'app.setAsDefaultProtocolClient("opencode"); export const url = "opencode://open";\n',
    };
    for (const [rel, content] of Object.entries(files)) {
      const full = path.join(forkDir, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content, "utf8");
    }

    const first = applyForkPatches(forkDir);
    assert.equal(first.ok, true);
    assert.ok(fs.existsSync(first.receiptPath));

    const verify = verifyForkPatches(forkDir);
    assert.equal(verify.ok, true, verify.issues.join("\n"));
    assert.equal(verify.checkedPatches, 10);

    // Idempotent second run
    const second = applyForkPatches(forkDir);
    assert.equal(second.applied.some((p) => p.changed), false);

    // Branding scan on patched tree passes
    const scan = scanDirectoryForBranding(forkDir);
    assert.equal(scan.ok, true, JSON.stringify(scan.violations, null, 2));
  });

  it("rejects mismatched OpenCode version unless --force is set", () => {
    const forkDir = makeTempDir("ef-opencode-mismatch-");
    fs.writeFileSync(path.join(forkDir, "package.json"), JSON.stringify({ name: "opencode", version: "1.9.0" }), "utf8");
    assert.throws(() => applyForkPatches(forkDir), /Expected OpenCode 2\.4\.5/);
  });
});

describe("fusion staging, integrity manifest, and asar-audit", () => {
  it("stages real fusion resources, verifies integrity manifest, and passes auditFusionBundle", async () => {
    const rendererDist = path.join(repoRoot(), "apps", "renderer", "dist", "app", "index.html");
    const pluginDist = path.join(repoRoot(), "apps", "opencode-plugin", "dist", "gui-experimental.cjs");
    assert.ok(fs.existsSync(rendererDist), `missing built renderer at ${rendererDist}`);
    assert.ok(fs.existsSync(pluginDist), `missing built opencode-plugin at ${pluginDist}`);

    const appRoot = makeTempDir("ef-fusion-app-");
    const resourcesRoot = path.join(appRoot, "resources");

    const staged = await stageFusionResources(resourcesRoot, { mode: "unsigned-dev" });
    assert.match(staged.nodeInfo.version, /^v24\./);
    assert.ok(staged.daemonInfo.sizeBytes > 1024);
    assert.ok(staged.daemonInfo.nativeCount >= 1);

    // Stage real ef-cli(.exe) binary (using real Node binary > 1 MB) for full bundle audit
    const cliName = process.platform === "win32" ? "ef-cli.exe" : "ef-cli";
    const cliPath = path.join(appRoot, cliName);
    fs.copyFileSync(process.execPath, cliPath);

    const manifestCheck = verifyFusionManifestCoverage(resourcesRoot);
    assert.equal(manifestCheck.ok, true);
    assert.equal(manifestCheck.percent, 100);

    const audit = auditFusionBundle(appRoot, { requireCli: true });
    assert.equal(audit.ok, true, audit.issues.join("\n"));

    // Negative test: tampering with a staged file must fail integrity verification
    const pluginServer = path.join(resourcesRoot, "plugins", "ef-harness", "dist", "server.js");
    fs.appendFileSync(pluginServer, "\n// tampered\n", "utf8");
    assert.throws(() => verifyFusionManifestCoverage(resourcesRoot), IntegrityManifestError);

    // Negative test: stub marker in ef-cli fails auditFusionResources
    fs.writeFileSync(cliPath, "MZEFHARNESS-STUB", "utf8");
    const stubAudit = auditFusionResources(resourcesRoot, { requireCli: true, verifyIntegrity: false });
    assert.equal(stubAudit.ok, false);
    assert.ok(stubAudit.issues.some((issue) => /ef-cli/.test(issue)));
  });

  it("rejects manifest missing fusion prefixes", () => {
    const dir = makeTempDir("ef-manifest-prefix-");
    fs.writeFileSync(path.join(dir, "dummy.txt"), "ok", "utf8");
    writeIntegrityManifest(dir, { mode: "unsigned-dev" });
    assert.throws(() => verifyFusionManifestCoverage(dir), /missing required fusion prefixes/i);
  });
});
