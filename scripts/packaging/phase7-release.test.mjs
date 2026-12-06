import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { applyForkPatches } from "../opencode-fork/apply-patches.mjs";
import { scanTextForLeftoverBranding } from "./branding-scan.mjs";
import { generateUpdateFeed } from "./generate-update-feed.mjs";
import { generateWingetManifests } from "./generate-winget-manifest.mjs";
import { writeIntegrityManifest } from "./lib/integrity-manifest.mjs";
import {
  buildFusionNsisInclude,
  FUSION_USER_PATH_ENTRY,
  writeFusionNsisInclude,
} from "./lib/nsis-fusion.mjs";
import { verifyUpstreamSync } from "./verify-upstream-sync.mjs";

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

describe("NSIS fusion include builder", () => {
  it("wires uninstall-preserve-repos.nsh and cleans PATH entries on uninstall", () => {
    const dir = makeTempDir("ef-nsis-fusion-");
    const outPath = path.join(dir, "fusion-installer.nsh");
    const result = writeFusionNsisInclude(outPath);
    assert.equal(fs.existsSync(outPath), true);
    assert.ok(result.bytes > 0);
    assert.ok(result.removedPathEntries.includes(FUSION_USER_PATH_ENTRY));

    const content = buildFusionNsisInclude();
    assert.match(content, /!macro customUninstall/);
    assert.match(content, /!macro customInstall/);
    assert.match(content, /Your Git repositories are never deleted\./);
    assert.match(content, /RMDir \/r "\$LOCALAPPDATA\\EFHarness\\cache"/);
    assert.ok(content.includes(FUSION_USER_PATH_ENTRY));
    assert.match(content, /WM_WININICHANGE/);

    const violations = scanTextForLeftoverBranding(content, "fusion-installer.nsh");
    assert.equal(violations.length, 0, JSON.stringify(violations));
  });
});

describe("winget manifest generator", () => {
  it("generates versioned winget YAML manifests for EFHarness and passes branding scan", () => {
    const dir = makeTempDir("ef-winget-");
    const sha256 = "a".repeat(64);
    const res = generateWingetManifests({
      packageId: "EFHarness.EFHarness",
      version: "1.2.3",
      installers: [
        { architecture: "x64", url: "https://releases.ef-harness.invalid/v1.2.3/EF-Harness-Setup-1.2.3-x64.exe", sha256 },
        { architecture: "arm64", url: "https://releases.ef-harness.invalid/v1.2.3/EF-Harness-Setup-1.2.3-arm64.exe", sha256 },
      ],
      outputDir: dir,
    });
    assert.equal(res.ok, true);
    assert.equal(res.writtenPaths.length, 3);
    assert.match(res.files["EFHarness.EFHarness.yaml"], /PackageVersion: 1\.2\.3/);
    assert.match(res.files["EFHarness.EFHarness.installer.yaml"], /InstallerType: nullsoft/);
    assert.match(res.files["EFHarness.EFHarness.installer.yaml"], new RegExp(sha256.toUpperCase()));
    assert.match(res.files["EFHarness.EFHarness.locale.en-US.yaml"], /PackageName: EF Harness/);
  });

  it("rejects invalid semver, non-HTTPS URLs, and invalid SHA-256 digests", () => {
    const sha256 = "b".repeat(64);
    assert.throws(
      () =>
        generateWingetManifests({
          version: "not-a-version",
          installers: [{ url: "https://example.invalid/a.exe", sha256 }],
        }),
      /PackageVersion/,
    );
    assert.throws(
      () =>
        generateWingetManifests({
          version: "1.0.0",
          installers: [{ url: "http://example.invalid/a.exe", sha256 }],
        }),
      /HTTPS/,
    );
    assert.throws(
      () =>
        generateWingetManifests({
          version: "1.0.0",
          installers: [{ url: "https://example.invalid/a.exe", sha256: "short" }],
        }),
      /64 hex chars/,
    );
  });
});

describe("update feed generator", () => {
  it("generates latest.yml and latest.json with SHA-512 and integrity coverage", () => {
    const dir = makeTempDir("ef-update-feed-");
    const installerPath = path.join(dir, "EF-Harness-Setup-1.2.3.exe");
    const payload = Buffer.from("MZEF-TEST-INSTALLER-PAYLOAD");
    fs.writeFileSync(installerPath, payload);
    const expectedSha512 = crypto.createHash("sha512").update(payload).digest("base64");

    const resourcesDir = path.join(dir, "resources");
    for (const rel of [
      "harnessd/app/harnessd-main.js",
      "ef-renderer/index.html",
      "plugins/ef-harness/dist/server.js",
    ]) {
      const full = path.join(resourcesDir, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, `// ${rel}\n`, "utf8");
    }
    writeIntegrityManifest(resourcesDir, { mode: "unsigned-dev" });

    const outDir = path.join(dir, "feed");
    const feed = generateUpdateFeed({
      version: "1.2.3",
      artifacts: [{ path: installerPath, arch: "x64" }],
      resourcesDir,
      outputDir: outDir,
      releaseDate: "2026-12-06T21:00:00.000Z",
    });

    assert.equal(feed.ok, true);
    assert.equal(fs.existsSync(feed.ymlPath), true);
    assert.equal(fs.existsSync(feed.jsonPath), true);
    assert.match(feed.yml, /version: 1\.2\.3/);
    assert.ok(feed.yml.includes(expectedSha512));
    assert.equal(feed.json.sha512, expectedSha512);
    assert.equal(feed.json.files[0].size, payload.length);
    assert.equal(feed.json.integrity?.covered, true);
    assert.equal(feed.json.integrity?.percent, 100);
    assert.equal(feed.json.integrity?.fileCount, 3);
  });
});

describe("verify-upstream-sync", () => {
  it("verifies repo branding, F1-F10 patch kit, and cache lowering baselines", () => {
    const res = verifyUpstreamSync();
    assert.equal(res.ok, true, JSON.stringify(res.issues, null, 2));
    assert.equal(res.patchKit.count, 10);
    assert.ok(res.cacheLowering.checkedBaselines >= 3);
  });

  it("verifies a patched OpenCode v2.4.5 fork tree and flags cache lowering regressions", () => {
    const forkDir = makeTempDir("ef-sync-fork-");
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
    applyForkPatches(forkDir);

    const okRes = verifyUpstreamSync({ forkDir });
    assert.equal(okRes.ok, true, JSON.stringify(okRes.issues, null, 2));
    assert.equal(okRes.forkVerify?.checkedPatches, 10);

    const regressed = verifyUpstreamSync({
      forkDir,
      measuredBaselines: {
        "apps/daemon/tests/models/cache-replay-baseline.json": {
          discoveryPrimary: 0.01,
          planner: 0.01,
          worker: 0.01,
        },
      },
    });
    assert.equal(regressed.ok, false);
    assert.ok(regressed.issues.some((issue) => issue.includes("[cache-lowering]")));
  });
});
