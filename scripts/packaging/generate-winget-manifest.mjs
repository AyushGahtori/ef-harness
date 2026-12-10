#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { scanTextForLeftoverBranding } from "./branding-scan.mjs";
import { ensureDir } from "./lib/paths.mjs";

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const SHA256_HEX_RE = /^[0-9a-fA-F]{64}$/;
const PACKAGE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9.-]*\.[A-Za-z0-9][A-Za-z0-9.-]*$/;
const VALID_ARCHITECTURES = new Set(["x64", "arm64"]);

/**
 * Validates winget manifest generation inputs.
 *
 * @param {{
 *   packageId?: string,
 *   packageName?: string,
 *   publisher?: string,
 *   version: string,
 *   installers: Array<{ architecture?: string, url: string, sha256: string }>,
 *   shortDescription?: string,
 *   license?: string,
 *   moniker?: string,
 * }} options
 */
export function validateWingetOptions(options) {
  const packageId = options.packageId ?? "EFHarness.EFHarness";
  const packageName = options.packageName ?? "EF Harness";
  const publisher = options.publisher ?? "EF Harness";
  const version = options.version;
  const installers = options.installers ?? [];

  if (!PACKAGE_ID_RE.test(packageId)) {
    throw new Error(`Invalid winget PackageIdentifier: ${packageId}`);
  }
  if (!version || !SEMVER_RE.test(version)) {
    throw new Error(`Invalid winget PackageVersion (expected semver): ${String(version)}`);
  }
  if (!Array.isArray(installers) || installers.length === 0) {
    throw new Error("At least one installer entry is required for winget manifest generation");
  }
  const normalizedInstallers = installers.map((inst, idx) => {
    const architecture = inst.architecture ?? "x64";
    if (!VALID_ARCHITECTURES.has(architecture)) {
      throw new Error(`Unsupported winget architecture at index ${idx}: ${architecture}`);
    }
    if (!inst.url || !inst.url.startsWith("https://")) {
      throw new Error(`Winget InstallerUrl must be HTTPS at index ${idx}: ${String(inst.url)}`);
    }
    if (!inst.sha256 || !SHA256_HEX_RE.test(inst.sha256)) {
      throw new Error(`Winget InstallerSha256 must be 64 hex chars at index ${idx}`);
    }
    return {
      architecture,
      url: inst.url,
      sha256: inst.sha256.toUpperCase(),
    };
  });

  return {
    packageId,
    packageName,
    publisher,
    version,
    shortDescription:
      options.shortDescription ?? "EF Harness desktop engineering workbench and daemon runtime.",
    license: options.license ?? "MIT",
    moniker: options.moniker ?? "ef-harness",
    installers: normalizedInstallers,
  };
}

/**
 * Generates versioned winget manifests (version, installer, defaultLocale) and writes them to `outputDir` when provided.
 *
 * @param {Parameters<typeof validateWingetOptions>[0] & { outputDir?: string }} options
 */
export function generateWingetManifests(options) {
  const cfg = validateWingetOptions(options);
  const manifestVersion = "1.6.0";

  const versionYaml = [
    `PackageIdentifier: ${cfg.packageId}`,
    `PackageVersion: ${cfg.version}`,
    "DefaultLocale: en-US",
    "ManifestType: version",
    `ManifestVersion: ${manifestVersion}`,
    "",
  ].join("\n");

  const installerLines = [
    `PackageIdentifier: ${cfg.packageId}`,
    `PackageVersion: ${cfg.version}`,
    "InstallerLocale: en-US",
    "Platform:",
    "  - Windows.Desktop",
    "MinimumOSVersion: 10.0.17763.0",
    "InstallerType: nullsoft",
    "Scope: user",
    "InstallModes:",
    "  - interactive",
    "  - silent",
    "  - silentWithProgress",
    "UpgradeBehavior: install",
    "Installers:",
  ];
  for (const inst of cfg.installers) {
    installerLines.push(
      `  - Architecture: ${inst.architecture}`,
      `    InstallerUrl: ${inst.url}`,
      `    InstallerSha256: ${inst.sha256}`,
    );
  }
  installerLines.push("ManifestType: installer", `ManifestVersion: ${manifestVersion}`, "");
  const installerYaml = installerLines.join("\n");

  const localeYaml = [
    `PackageIdentifier: ${cfg.packageId}`,
    `PackageVersion: ${cfg.version}`,
    "PackageLocale: en-US",
    `Publisher: ${cfg.publisher}`,
    `PackageName: ${cfg.packageName}`,
    `License: ${cfg.license}`,
    `ShortDescription: ${cfg.shortDescription}`,
    `Moniker: ${cfg.moniker}`,
    "ManifestType: defaultLocale",
    `ManifestVersion: ${manifestVersion}`,
    "",
  ].join("\n");

  const files = {
    [`${cfg.packageId}.yaml`]: versionYaml,
    [`${cfg.packageId}.installer.yaml`]: installerYaml,
    [`${cfg.packageId}.locale.en-US.yaml`]: localeYaml,
  };

  for (const [name, content] of Object.entries(files)) {
    const violations = scanTextForLeftoverBranding(content, name);
    if (violations.length > 0) {
      throw new Error(`Branding violation in generated winget manifest ${name}: ${violations[0].reason}`);
    }
  }

  const writtenPaths = [];
  if (options.outputDir) {
    ensureDir(options.outputDir);
    for (const [name, content] of Object.entries(files)) {
      const dest = path.join(options.outputDir, name);
      fs.writeFileSync(dest, content, "utf8");
      writtenPaths.push(dest);
    }
  }

  return {
    ok: true,
    packageId: cfg.packageId,
    version: cfg.version,
    files,
    writtenPaths,
  };
}

function parseArgs(argv) {
  let packageId = "EFHarness.EFHarness";
  let version = "";
  let url = "";
  let sha256 = "";
  let arch = "x64";
  let outputDir = "";
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--package-id" && argv[i + 1]) {
      packageId = argv[++i];
    } else if (arg === "--version" && argv[i + 1]) {
      version = argv[++i];
    } else if (arg === "--url" && argv[i + 1]) {
      url = argv[++i];
    } else if (arg === "--sha256" && argv[i + 1]) {
      sha256 = argv[++i];
    } else if (arg === "--arch" && argv[i + 1]) {
      arch = argv[++i];
    } else if ((arg === "--output" || arg === "--output-dir") && argv[i + 1]) {
      outputDir = path.resolve(argv[++i]);
    }
  }
  return { packageId, version, url, sha256, arch, outputDir };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const args = parseArgs(process.argv.slice(2));
  const result = generateWingetManifests({
    packageId: args.packageId,
    version: args.version,
    installers: [{ architecture: args.arch, url: args.url, sha256: args.sha256 }],
    outputDir: args.outputDir || undefined,
  });
  console.log(JSON.stringify({ ok: result.ok, packageId: result.packageId, version: result.version, writtenPaths: result.writtenPaths }, null, 2));
}
