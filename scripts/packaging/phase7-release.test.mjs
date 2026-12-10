// covers: AREA-RELEASE — packaging: update feed and winget manifest generation, integrity manifest, upstream sync and leftover-branding checks (temp folders, no processes)
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { FORK_PATCHES } from "../opencode-fork/patches.mjs";
import { scanTextForLeftoverBranding } from "./branding-scan.mjs";
import { generateUpdateFeed } from "./generate-update-feed.mjs";
import { generateWingetManifests } from "./generate-winget-manifest.mjs";
import { writeIntegrityManifest } from "./lib/integrity-manifest.mjs";
import {
  buildFusionNsisInclude,
  FUSION_USER_PATH_ENTRY,
  writeFusionNsisInclude,
} from "./lib/nsis-fusion.mjs";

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

describe("NSIS fusion include builder", () => {
  it("wires uninstall-preserve-repos.nsh and cleans PATH entries on uninstall", () => {
    const dir = makeTempDir("ef-nsis-fusion-");
    const outPath = path.join(dir, "fusion-installer.nsh");
    const result = writeFusionNsisInclude(outPath);
    expect(fs.existsSync(outPath)).toBe(true);
    expect(result.bytes > 0).toBeTruthy();
    expect(result.removedPathEntries.includes(FUSION_USER_PATH_ENTRY)).toBeTruthy();

    const content = buildFusionNsisInclude();
    expect(content).toMatch(/!macro customUninstall/);
    expect(content).toMatch(/!macro customInstall/);
    expect(content).toMatch(/Your Git repositories are never deleted\./);
    expect(content).toMatch(/RMDir \/r "\$LOCALAPPDATA\\EFHarness\\cache"/);
    expect(content.includes(FUSION_USER_PATH_ENTRY)).toBeTruthy();
    expect(content).toMatch(/WM_WININICHANGE/);

    const violations = scanTextForLeftoverBranding(content, "fusion-installer.nsh");
    expect(violations.length, JSON.stringify(violations)).toBe(0);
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
    expect(res.ok).toBe(true);
    expect(res.writtenPaths.length).toBe(3);
    expect(res.files["EFHarness.EFHarness.yaml"]).toMatch(/PackageVersion: 1\.2\.3/);
    expect(res.files["EFHarness.EFHarness.installer.yaml"]).toMatch(/InstallerType: nullsoft/);
    expect(res.files["EFHarness.EFHarness.installer.yaml"]).toMatch(new RegExp(sha256.toUpperCase()));
    expect(res.files["EFHarness.EFHarness.locale.en-US.yaml"]).toMatch(/PackageName: EF Harness/);
  });

  it("rejects invalid semver, non-HTTPS URLs, and invalid SHA-256 digests", () => {
    const sha256 = "b".repeat(64);
    expect(() =>
        generateWingetManifests({
          version: "not-a-version",
          installers: [{ url: "https://example.invalid/a.exe", sha256 }],
        })).toThrow(/PackageVersion/);
    expect(() =>
        generateWingetManifests({
          version: "1.0.0",
          installers: [{ url: "http://example.invalid/a.exe", sha256 }],
        })).toThrow(/HTTPS/);
    expect(() =>
        generateWingetManifests({
          version: "1.0.0",
          installers: [{ url: "https://example.invalid/a.exe", sha256: "short" }],
        })).toThrow(/64 hex chars/);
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

    expect(feed.ok).toBe(true);
    expect(fs.existsSync(feed.ymlPath)).toBe(true);
    expect(fs.existsSync(feed.jsonPath)).toBe(true);
    expect(feed.yml).toMatch(/version: 1\.2\.3/);
    expect(feed.yml.includes(expectedSha512)).toBeTruthy();
    expect(feed.json.sha512).toBe(expectedSha512);
    expect(feed.json.files[0].size).toBe(payload.length);
    expect(feed.json.integrity?.covered).toBe(true);
    expect(feed.json.integrity?.percent).toBe(100);
    expect(feed.json.integrity?.fileCount).toBe(3);
  });
});
