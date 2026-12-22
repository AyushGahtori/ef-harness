#!/usr/bin/env bun
// Builds the Windows installer for EF Harness from the patched OpenCode clone and this repo's bundles.
//
//   bun scripts/packaging/build-win-installer.ts [--app <clone>] [--out <dir>] [--baseline] [--cli <ef-cli.exe>]
//     [--tools-dir <dir>] [--release]
//
// --release   for a published build: fails without the shipped tools or a licence text for any shipped package
//
// --tools-dir unpacked MinGit, Node zip and pnpm to ship inside the app (lib/tools-staging.mjs); EF_TOOLS_DIR also
//             works. A signed (release) build fails without it.
// --app       the patched clone (default: the sibling ef-harness-app folder)
// --out       output folder (default: dist/win-installer under this repo, which is gitignored)
// --baseline  also packs the unmodified electron-builder config so the size report can show what was removed
//
// The CLI (packages/cli, `bun run script/build.ts --single`) is built automatically when it is missing or older
// than the patch receipt. Bun, Node 24 (the running node is used by default) and the NSIS cache are needed.
//
// Output: <out>/EF-Harness-Setup.exe (the installer), <out>/build/win-unpacked (the installed layout),
// <out>/size-report.json. Signing runs only when a certificate is configured through EF_CODE_SIGNING_CERT_THUMBPRINT,
// AZURE_TRUSTED_SIGNING_ACCOUNT or WINDOWS_SIGNING_CERTIFICATE_FILE (lib/signing.mjs). Otherwise the build is
// labelled UNSIGNED. signAndEditExecutable stays on so electron-builder sets the icon and version info; it downloads
// winCodeSign-2.6.0 once through its cache for that and signs nothing without a certificate.

import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// @ts-expect-error plain ESM helper shared with the other packaging scripts
import { hasAuthenticodeCredentials, signPeFiles } from "./lib/signing.mjs";
// @ts-expect-error plain ESM helper shared with the other packaging scripts
import { buildFusionNsisInclude } from "./lib/nsis-fusion.mjs";
// @ts-expect-error plain ESM helper shared with the other packaging scripts
import { generateUpdateFeed } from "./generate-update-feed.mjs";
// @ts-expect-error plain ESM helper shared with the other packaging scripts
import { buildNotices } from "./third-party-notices.mjs";
// @ts-expect-error plain ESM helper shared with the other packaging scripts
import { writeIntegrityManifest } from "./lib/integrity-manifest.mjs";
// @ts-expect-error plain ESM helper shared with the other packaging scripts
import { buildInstallHelperNsis, buildUninstallNsis, UNINSTALL_HELPER } from "./lib/nsis-uninstall.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const args = process.argv.slice(2);
const option = (name: string) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};
const APP = path.resolve(option("--app") ?? path.join(REPO, "..", "ef-harness-app"));
// EF Harness has one version, in the root package.json. A release is the tag v<version>.
// EF_E2E_APP_VERSION is for a local update test only: a second build whose version a localhost feed advertises.
const VERSION: string = process.env.EF_E2E_APP_VERSION ?? JSON.parse(readFileSync(path.join(REPO, "package.json"), "utf8")).version;
const OUT = path.resolve(option("--out") ?? path.join(REPO, "dist", "win-installer"));
const BASELINE = args.includes("--baseline");
const RELEASE = args.includes("--release");
const TOOLS_DIR = option("--tools-dir") ?? process.env.EF_TOOLS_DIR;
// Task 01's finished ef-cli. When set, the installer ships this binary instead of rebuilding packages/cli.
const CLI_OVERRIDE = option("--cli") ?? process.env.EF_CLI_PATH;

// The desktop adopts the background service only when this string equals the version compiled into ef-cli.exe,
// so ef-cli.version is written from what the binary itself reports.
function shippedCliVersion(binary: string): string {
  const result = spawnSync(binary, ["--version"], { encoding: "utf8", timeout: 60_000, windowsHide: true });
  const text = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  const match = text.match(/v(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)/);
  if (result.status !== 0 || !match?.[1]) {
    throw new Error(`could not read the version from ${binary}: ${text.trim() || result.error?.message || "no output"}`);
  }
  console.log(`ef-cli.version: ${match[1]}`);
  return match[1];
}

const DESKTOP = path.join(APP, "packages", "desktop");
const RESOURCES = path.join(DESKTOP, "resources");
const CLI_DIR = path.join(APP, "packages", "cli", "dist", "cli-windows-x64");
const CLI_EXE = path.join(CLI_DIR, "bin", "ef-cli.exe");
// The installed package's name. It names the updater's download folder, which must not be stock OpenCode's.
const PACKAGE_NAME = "ef-harness-desktop";
// The installed app updates from this repository's GitHub releases, never from the app's own OpenCode feed.
// For a local update test only, EF_E2E_FEED_URL points it at a localhost feed instead.
const UPDATE_FEED = process.env.EF_E2E_FEED_URL
  ? { provider: "generic", url: process.env.EF_E2E_FEED_URL, channel: "latest", useMultipleRangeRequest: false }
  : { provider: "github", owner: "ayushgahtori", repo: "ef-harness" };
const UNPACKED_OUT = path.join(OUT, "build");
const UNPACKED = path.join(UNPACKED_OUT, "win-unpacked");
const BASELINE_OUT = path.join(OUT, "baseline");
const INSTALLER = path.join(OUT, "EF-Harness-Setup.exe");
const STAGE = path.join(OUT, "stage");
const NSIS_INCLUDE = path.join(OUT, "nsis", "installer.nsh");

// Copied into resources/ before packing; electron-builder's extraResources then places them under the install
// directory. The same paths stay out of app.asar so each file is stored once.
// Every entry of the staged bundle. They are all listed in integrity-manifest.json, so the installed tree must carry all of them.
const STAGED_BUNDLE_ENTRIES = [
  "harnessd", "ef-renderer", "plugins", "bin", "corpus", "office", "wasm", "policy", "skills",
  "opening-prompts.md", "integrity-manifest.json", "integrity-manifest.meta.json",
];
const STAGED_IN_RESOURCES = [...STAGED_BUNDLE_ENTRIES, "ef-cli.exe", "ef-cli.version"];

// Excluded from app.asar. Each pattern is appended after electron-builder's own file list, so it wins.
const EXCLUDED_FROM_ASAR = [
  "!resources/harnessd{,/**/*}",
  "!resources/ef-renderer{,/**/*}",
  "!resources/plugins{,/**/*}",
  "!resources/bin{,/**/*}",
  "!resources/windows{,/**/*}",
  "!resources/linux{,/**/*}",
  "!resources/corpus{,/**/*}",
  "!resources/office{,/**/*}",
  "!resources/wasm{,/**/*}",
  "!resources/policy{,/**/*}",
  "!resources/skills{,/**/*}",
  "!resources/opening-prompts.md",
  "!resources/integrity-manifest.json",
  "!resources/integrity-manifest.meta.json",
  "!**/*.map",
  "!**/node_modules/**/*.md",
  "!**/node_modules/**/{test,tests,__tests__,__mocks__}{,/**/*}",
];

const UNSIGNED_BANNER = [
  "============================================================",
  "  UNSIGNED build: no code-signing certificate is configured.",
  "  Set EF_CODE_SIGNING_CERT_THUMBPRINT, AZURE_TRUSTED_SIGNING_ACCOUNT",
  "  or WINDOWS_SIGNING_CERTIFICATE_FILE to sign the installer.",
  "============================================================",
].join("\n");

function step(label: string, message: string) {
  console.log(`\n[${label}] ${message}`);
}

function run(command: string, commandArgs: string[], cwd?: string, env: Record<string, string> = {}) {
  const result = spawnSync(command, commandArgs, { cwd, stdio: "inherit", windowsHide: true, env: { ...process.env, ...env } });
  if (result.status !== 0) {
    throw new Error(`${command} ${commandArgs.join(" ")} exited with ${result.status ?? result.signal}`);
  }
}

/** Adds a notice for everything shipped to the staged licence file, and signs the staged file list again. */
function writeNotices(strict: boolean, mode: string) {
  const folders = (root: string) => readdirSync(root).map((name) => path.join(root, name)).filter((dir) => existsSync(path.join(dir, "package.json")));
  const file = path.join(STAGE, "THIRD_PARTY_LICENSES.md");
  const notices = buildNotices({
    trees: [STAGE],
    projects: [...folders(path.join(REPO, "apps")), ...folders(path.join(REPO, "packages")), ...["desktop", "app", "cli"].map((name) => path.join(APP, "packages", name))],
    toolsDir: TOOLS_DIR ? path.resolve(TOOLS_DIR) : undefined,
    base: readFileSync(file, "utf8"),
  });
  if (notices.missing.length > 0) {
    const message = `no licence text for ${notices.missing.length} shipped packages (scripts/packaging/license-texts/):\n  ${notices.missing.join("\n  ")}`;
    if (strict) throw new Error(message);
    console.warn(message);
  }
  writeFileSync(file, notices.text, "utf8");
  writeIntegrityManifest(STAGE, { mode });
}

function treeBytes(root: string): number {
  let total = 0;
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const full = path.join(root, entry.name);
    total += entry.isDirectory() ? treeBytes(full) : statSync(full).size;
  }
  return total;
}

function findPortableExecutables(root: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) found.push(...findPortableExecutables(full));
    else if (/\.(exe|node)$/i.test(entry.name)) found.push(full);
  }
  return found;
}

function replaceOnce(source: string, anchor: string, replacement: string): string {
  if (source.split(anchor).length !== 2) throw new Error(`NSIS anchor must occur exactly once: ${anchor.slice(0, 60)}`);
  return source.replace(anchor, replacement);
}

async function main() {
  const signed = hasAuthenticodeCredentials();
  // lib/signing.mjs signs only through signtool with a certificate thumbprint. Failing here, before the
  // long pack, is clearer than failing after it when only the Azure or certificate-file variable is set.
  if (signed && !process.env.EF_CODE_SIGNING_CERT_THUMBPRINT) {
    throw new Error(
      "signing: set EF_CODE_SIGNING_CERT_THUMBPRINT. Azure Trusted Signing and WINDOWS_SIGNING_CERTIFICATE_FILE are not wired into lib/signing.mjs yet.",
    );
  }
  if (RELEASE && !TOOLS_DIR) throw new Error("a release must ship Git, npm and pnpm: pass --tools-dir or set EF_TOOLS_DIR");
  console.log(`EF Harness Windows installer build`);
  console.log(`  clone:  ${APP}`);
  console.log(`  output: ${OUT}`);
  console.log(`  signing: ${signed ? "certificate configured" : "not configured (UNSIGNED build)"}`);
  if (!signed) console.warn(`\n${UNSIGNED_BANNER}`);

  step("1/8", "Verify the patched clone against the fork-kit receipt");
  run("node", [path.join(REPO, "scripts", "opencode-fork", "verify-patches.mjs"), "--target", APP]);

  step("2/8", "Make sure the bundled CLI is built from the current patched clone");
  // The CLI is built every time, so the installer never ships a stale binary. It is a release-channel build, which
  // gives the installed app its own service file and port, apart from a run from source. Its version carries EF's,
  // so after an update the app replaces the service that is still running instead of adopting it.
  // --cli / EF_CLI_PATH ships a finished binary (task 01) instead.
  if (CLI_OVERRIDE) {
    const override = path.resolve(CLI_OVERRIDE);
    if (!existsSync(override)) throw new Error(`--cli binary not found: ${override}`);
    mkdirSync(path.dirname(CLI_EXE), { recursive: true });
    copyFileSync(override, CLI_EXE);
    console.log(`using ef-cli.exe from ${override}`);
  } else {
    const base = JSON.parse(readFileSync(path.join(APP, "packages", "cli", "package.json"), "utf8")).version;
    run("bun", ["run", "script/build.ts", "--single"], path.join(APP, "packages", "cli"), {
      OPENCODE_CHANNEL: "latest",
      OPENCODE_VERSION: `${base}+ef.${VERSION}`,
    });
  }
  if (!existsSync(CLI_EXE)) throw new Error(`CLI build did not produce ${CLI_EXE}`);

  step("3/8", "Stage the harnessd Node 24 runtime, daemon bundle, renderer, plugin and ef launcher");
  rmSync(STAGE, { recursive: true, force: true });
  const nodeBin = spawnSync("node", ["-p", "process.execPath"], { encoding: "utf8" }).stdout.trim();
  run("node", [
    path.join(REPO, "scripts", "packaging", "stage-fusion-bundle.mjs"),
    signed ? "--release" : "--unsigned-dev",
    "--output",
    STAGE,
    "--node-bin",
    nodeBin,
    ...(TOOLS_DIR ? ["--tools-dir", path.resolve(TOOLS_DIR)] : []),
  ]);

  writeNotices(RELEASE || signed, signed ? "release" : "unsigned-dev");

  step("4/8", "Copy the staged bundles and ef-cli into the clone's resources/");
  for (const name of STAGED_IN_RESOURCES) rmSync(path.join(RESOURCES, name), { recursive: true, force: true });
  for (const name of STAGED_BUNDLE_ENTRIES) {
    cpSync(path.join(STAGE, name), path.join(RESOURCES, name), { recursive: true });
  }
  copyFileSync(CLI_EXE, path.join(RESOURCES, "ef-cli.exe"));
  const cliVersion = shippedCliVersion(path.join(RESOURCES, "ef-cli.exe"));
  writeFileSync(path.join(RESOURCES, "ef-cli.version"), cliVersion);

  const notice = path.join(RESOURCES, "THIRD_PARTY_LICENSES.md");
  const originalNotice = readFileSync(notice);
  try {
    copyFileSync(path.join(STAGE, "THIRD_PARTY_LICENSES.md"), notice);
    step("5/8", "Build the Electron bundles (electron-vite) and check them");
    run("bun", ["./script/copy-icons.ts", "prod"], DESKTOP);
    // Without this the window code is built as the "dev" channel and the installed app uses the dev app's data folder.
    run("bun", ["x", "electron-vite", "build"], DESKTOP, { OPENCODE_CHANNEL: "prod" });
    const { verifyBundles } = await import(pathToFileURL(path.join(DESKTOP, "script", "verify-bundles.ts")).href);
    await verifyBundles(path.join(DESKTOP, "out"));

    step("6/8", "Write the NSIS include: installer.nsh plus PATH registration for resources\\bin");
    const fusion: string = buildFusionNsisInclude();
    const helpers = fusion.slice(0, fusion.indexOf("!macro customInstall")).trimEnd();
    // The clone checks files out with CRLF; the anchors below are written with LF.
    let nsh = readFileSync(path.join(RESOURCES, "windows", "installer.nsh"), "utf8").replace(/\r\n/g, "\n");
    nsh = replaceOnce(
      nsh,
      "  !insertmacro leaveSharedInstall\n!macroend",
      '  !insertmacro efAddDirToUserPath "$INSTDIR\\resources\\bin"\n  !insertmacro efInstallUninstallHelper\n  !insertmacro leaveSharedInstall\n!macroend',
    );
    nsh = replaceOnce(
      nsh,
      "    ef_cache_done:\n  ${EndIf}\n!macroend",
      '    ef_cache_done:\n    !insertmacro efRemoveDirFromUserPath "$INSTDIR\\resources\\bin"\n  ${EndIf}\n!macroend',
    );
    // The service is stopped before the first file goes: the uninstaller's own macro runs first in customUnInstall.
    nsh = replaceOnce(
      nsh,
      "!macro customUnInstall\n  ${IfNot} ${isUpdated}",
      "!macro customUnInstall\n  !insertmacro efUninstallService\n  ${IfNot} ${isUpdated}",
    );
    // The app-running check quit the silent uninstall (RETRY/CANCEL answers CANCEL in silent mode) when a process
    // under the install directory outlived its termination pass by two seconds. The uninstaller now keeps waiting
    // for up to 60 seconds, then carries on: the helper stops what is left and file removal retries.
    nsh = replaceOnce(
      nsh,
      '      ${If} ${Cmd} `MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDCANCEL IDCANCEL`\n        Quit\n      ${EndIf}\n      System::Call "kernel32::GetTickCount() i .R8"\n    ${EndIf}',
      [
        "      !ifdef BUILD_UNINSTALLER",
        "        ${If} $1 >= 60000",
        '          DetailPrint "EF Harness: still running after 60 seconds, continuing the uninstall"',
        "          ${ExitDo}",
        "        ${EndIf}",
        "      !else",
        '        ${If} ${Cmd} `MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDCANCEL IDCANCEL`',
        "          Quit",
        "        ${EndIf}",
        '        System::Call "kernel32::GetTickCount() i .R8"',
        "      !endif",
        "    ${EndIf}",
      ].join("\n"),
    );
    mkdirSync(path.dirname(NSIS_INCLUDE), { recursive: true });
    const helperScript = path.join(path.dirname(NSIS_INCLUDE), "efh-uninstall.ps1");
    writeFileSync(helperScript, UNINSTALL_HELPER, "utf8");
    writeFileSync(NSIS_INCLUDE, `${helpers}\n${buildInstallHelperNsis(helperScript)}\n${buildUninstallNsis()}\n${nsh}`, "utf8");

    // createRequire keeps electron-builder resolved from the clone, which owns the pinned version.
    const requireFromDesktop = createRequire(path.join(DESKTOP, "package.json"));
    const builder = requireFromDesktop("electron-builder");
    const { build, Platform, Arch } = builder;

    process.env.OPENCODE_CHANNEL = "prod";
    const configModule = await import(pathToFileURL(path.join(DESKTOP, "electron-builder.config.ts")).href);

    // electron-builder normalizes files and extraResources in place, so every build gets a fresh getConfig().
    const baselineConfig = () => {
      const fresh = configModule.getConfig();
      return {
        ...fresh,
        win: { ...fresh.win, signAndEditExecutable: false },
        directories: { ...fresh.directories, output: BASELINE_OUT },
      };
    };
    const modifiedConfig = (output: string) => {
      const fresh = configModule.getConfig();
      const winConfig = signed
        ? { ...fresh.win, signExecutable: false }
        : { ...fresh.win, signAndEditExecutable: true };
      const extraResources = fresh.extraResources.map((entry: { filter: string[] }, index: number) =>
        index === 0 ? { ...entry, filter: [...entry.filter, "bin/**/*", "corpus/**/*", "office/**/*", "wasm/**/*", "policy/**/*", "skills/**/*", "opening-prompts.md", "integrity-manifest.json", "integrity-manifest.meta.json"] } : entry,
      );
      return {
        ...fresh,
        win: winConfig,
        // electron-builder 26 has no top-level companyName. VersionInfo CompanyName and the NSIS publisher come from
        // metadata.author.name, so the EF Harness author replaces the upstream "OpenCode" author in the clone package.json.
        extraMetadata: {
          ...fresh.extraMetadata,
          author: { name: "EF Harness" },
          name: PACKAGE_NAME,
          version: VERSION,
        },
        copyright: "Copyright © 2026 EF Harness",
        publish: UPDATE_FEED,
        files: [...fresh.files, ...EXCLUDED_FROM_ASAR],
        extraResources,
        nsis: { ...fresh.nsis, include: NSIS_INCLUDE, artifactName: "EF-Harness-Setup.exe" },
        directories: { ...fresh.directories, output },
      };
    };

    if (BASELINE) {
      step("6b/8", "Pack the unmodified config for the size comparison");
      await build({
        projectDir: DESKTOP,
        targets: Platform.WINDOWS.createTarget("dir", Arch.x64),
        publish: "never",
        config: baselineConfig(),
      });
    }

    step("7/8", "Pack the unpacked app, sign app-owned PE files if a certificate is configured");
    await build({
      projectDir: DESKTOP,
      targets: Platform.WINDOWS.createTarget("dir", Arch.x64),
      publish: "never",
      config: modifiedConfig(UNPACKED_OUT),
    });
    if (signed) signPeFiles(findPortableExecutables(UNPACKED));
    // electron-builder writes app-update.yml only when one run both packs the app and builds the installer. These are
    // two runs, so it is written here. Without it the installed app never checks for updates.
    writeFileSync(
      path.join(UNPACKED, "resources", "app-update.yml"),
      Object.entries({ ...UPDATE_FEED, updaterCacheDirName: `${PACKAGE_NAME}-updater` })
        .map(([key, value]) => `${key}: ${JSON.stringify(value)}\n`)
        .join(""),
      "utf8",
    );

    step("8/8", "Build the NSIS installer from the unpacked app and sign it if a certificate is configured");
    await build({
      projectDir: DESKTOP,
      targets: Platform.WINDOWS.createTarget("nsis", Arch.x64),
      publish: "never",
      prepackaged: UNPACKED,
      config: modifiedConfig(UNPACKED_OUT),
    });
    const builtInstaller = path.join(UNPACKED_OUT, "EF-Harness-Setup.exe");
    if (!existsSync(builtInstaller)) throw new Error(`NSIS build produced no installer at ${builtInstaller}`);
    if (signed) signPeFiles([builtInstaller]);
    copyFileSync(builtInstaller, INSTALLER);
    // A release holds the installer, its blockmap (so an update downloads only what changed) and latest.yml, which
    // the installed app reads. latest.yml is written here, after signing, so its checksum matches the shipped file.
    copyFileSync(`${builtInstaller}.blockmap`, `${INSTALLER}.blockmap`);
    generateUpdateFeed({ version: VERSION, artifacts: [INSTALLER], outputDir: OUT });

    const report = {
      signed,
      installerPath: INSTALLER,
      installerBytes: statSync(INSTALLER).size,
      installedBytes: treeBytes(UNPACKED),
      baselineInstalledBytes: BASELINE ? treeBytes(path.join(BASELINE_OUT, "win-unpacked")) : null,
    };
    writeFileSync(path.join(OUT, "size-report.json"), `${JSON.stringify(report, null, 2)}\n`, "utf8");
    console.log(`\n${JSON.stringify(report, null, 2)}`);
    if (!signed) console.warn(`\n${UNSIGNED_BANNER}`);
  } finally {
    writeFileSync(notice, originalNotice);
    // A just-packed binary can stay locked for a moment on Windows. Retry, and do not fail a finished
    // installer because the clone resources cleanup lost the race.
    for (const name of STAGED_IN_RESOURCES) {
      const target = path.join(RESOURCES, name);
      let removed = !existsSync(target);
      let lastError: unknown;
      for (let attempt = 1; attempt <= 10 && !removed; attempt += 1) {
        try {
          rmSync(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
          removed = true;
        } catch (error) {
          lastError = error;
          const waitMs = 400 * attempt;
          const bunSleep = (globalThis as { Bun?: { sleepSync?: (ms: number) => void } }).Bun?.sleepSync;
          if (bunSleep) bunSleep(waitMs);
          else {
            const end = Date.now() + waitMs;
            while (Date.now() < end) {}
          }
        }
      }
      if (!removed && existsSync(target)) {
        console.warn(
          `cleanup left ${target}: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
        );
      }
    }
  }
}

main().catch((error) => {
  console.error(`\nBUILD FAILED: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
  process.exit(1);
});
