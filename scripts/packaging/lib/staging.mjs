import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { assertCompiledApplicationAsar } from "./asar-audit.mjs";
import { writeIntegrityManifest } from "./integrity-manifest.mjs";
import {
  desktopBuildRoot,
  ensureDir,
  repoRoot,
  walkFiles,
  winUnpackedDir,
} from "./paths.mjs";
import { writeSbomAndChecksums } from "./sbom.mjs";

const INSTALLER_BUDGET_BYTES = 180 * 1024 * 1024;
const WASM_MAGIC = Buffer.from([0x00, 0x61, 0x73, 0x6d]);

export function copyFiltered(src, dest) {
  fs.cpSync(src, dest, {
    recursive: true,
    force: true,
    filter: (source) => {
      const base = path.basename(source);
      return base !== "node_modules" && !base.endsWith(".tsbuildinfo");
    },
  });
}

export function assertNonEmptyDir(abs, label) {
  if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) {
    throw new Error(`missing ${label} at ${abs}`);
  }
  if (walkFiles(abs).length === 0) {
    throw new Error(`${label} at ${abs} is empty`);
  }
}

function assertWasmFile(filePath, label) {
  if (!fs.existsSync(filePath) || fs.statSync(filePath).size < 1024) {
    throw new Error(`${label} is missing or too small to be a wasm module (${filePath})`);
  }
  const handle = fs.openSync(filePath, "r");
  try {
    const magic = Buffer.alloc(4);
    fs.readSync(handle, magic, 0, 4, 0);
    if (!magic.equals(WASM_MAGIC)) {
      throw new Error(`${label} is not a wasm module (${filePath})`);
    }
  } finally {
    fs.closeSync(handle);
  }
}

export function packageRoots(name) {
  const roots = [];
  const direct = path.join(repoRoot(), "node_modules", name);
  if (fs.existsSync(direct)) roots.push(direct);
  const pnpm = path.join(repoRoot(), "node_modules", ".pnpm");
  if (!fs.existsSync(pnpm)) return roots;
  const prefix = `${name.replaceAll("/", "+")}@`;
  for (const entry of fs.readdirSync(pnpm)) {
    if (!entry.startsWith(prefix)) continue;
    const inner = path.join(pnpm, entry, "node_modules", name);
    if (fs.existsSync(inner)) roots.push(inner);
  }
  return roots;
}

function largestWasm(roots, acceptName) {
  let best = null;
  for (const root of roots) {
    const stack = [root];
    while (stack.length > 0) {
      const dir = stack.pop();
      if (!dir) continue;
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === "test" || entry.name === "tests" || entry.name === "debug") continue;
          stack.push(full);
        } else if (entry.isFile() && entry.name.endsWith(".wasm") && acceptName(entry.name)) {
          const size = fs.statSync(full).size;
          if (!best || size > best.size) best = { full, size, name: entry.name };
        }
      }
    }
  }
  return best;
}

function findOnPath(name) {
  const entries = (process.env.PATH ?? "").split(path.delimiter).filter((entry) => entry.length > 0);
  for (const entry of entries) {
    const full = path.join(entry, name);
    if (fs.existsSync(full) && fs.statSync(full).isFile()) return full;
  }
  return null;
}

function readToolVersion(binary) {
  const result = spawnSync(binary, ["--version"], { encoding: "utf8", windowsHide: true });
  return (result.stdout || result.stderr || "").trim().split(/\r?\n/)[0] ?? "";
}

export function copyCorpus(resourcesRoot) {
  const parts = ["packs", "elaborations", "rules-seams", "policies", "skills"];
  for (const part of parts) {
    const src = path.join(repoRoot(), "corpus", part);
    assertNonEmptyDir(src, `corpus/${part}`);
    copyFiltered(src, path.join(resourcesRoot, "corpus", part));
  }
  const skill = path.join(resourcesRoot, "corpus", "skills", "m2", "infer-or-ask", "SKILL.md");
  if (!fs.existsSync(skill) || fs.statSync(skill).size === 0) {
    throw new Error("bundled corpus/skills/m2/infer-or-ask/SKILL.md is missing or empty");
  }
}

export function copyOffice(resourcesRoot) {
  const src = path.join(repoRoot(), "apps", "renderer", "assets", "office");
  assertNonEmptyDir(src, "apps/renderer/assets/office");
  copyFiltered(src, path.join(resourcesRoot, "office"));
  const atlas = path.join(resourcesRoot, "office", "cozy-office-atlas.png");
  if (!fs.existsSync(atlas) || fs.statSync(atlas).size === 0) {
    throw new Error("office atlas art is missing or empty");
  }
}

export function copyWasm(resourcesRoot) {
  const dest = path.join(resourcesRoot, "wasm");
  ensureDir(dest);
  const grammars = path.join(repoRoot(), "packages", "brownfield", "grammars");
  for (const name of ["tree-sitter-javascript.wasm", "tree-sitter-typescript.wasm", "tree-sitter-tsx.wasm"]) {
    const src = path.join(grammars, name);
    assertWasmFile(src, name);
    fs.copyFileSync(src, path.join(dest, name));
  }
  const runtime = largestWasm(packageRoots("web-tree-sitter"), () => true);
  if (runtime) {
    assertWasmFile(runtime.full, "web-tree-sitter runtime");
    fs.copyFileSync(runtime.full, path.join(dest, "tree-sitter.wasm"));
  }
  const z3 = largestWasm(packageRoots("z3-solver"), () => true);
  if (!z3) {
    throw new Error("z3-solver wasm was not found under node_modules/z3-solver");
  }
  assertWasmFile(z3.full, "z3-solver");
  fs.copyFileSync(z3.full, path.join(dest, "z3.wasm"));
}

export function copyPolicy(resourcesRoot) {
  const src = path.join(repoRoot(), "packages", "providers", "src", "policy", "provider-policy.json");
  if (!fs.existsSync(src) || fs.statSync(src).size === 0) {
    throw new Error("signed provider policy is missing");
  }
  const parsed = JSON.parse(fs.readFileSync(src, "utf8"));
  if (!parsed.signature || parsed.signature.alg !== "Ed25519") {
    throw new Error("provider policy is missing its Ed25519 signature");
  }
  const dest = path.join(resourcesRoot, "policy", "provider-policy.json");
  ensureDir(path.dirname(dest));
  fs.copyFileSync(src, dest);
}

function copyDaemon(resourcesRoot) {
  const src = path.join(repoRoot(), "apps", "daemon", "dist");
  assertNonEmptyDir(src, "apps/daemon/dist");
  copyFiltered(src, path.join(resourcesRoot, "bin", "harnessd"));
  const entry = path.join(resourcesRoot, "bin", "harnessd", "bootstrap", "harnessd-main.js");
  if (!fs.existsSync(entry) || fs.statSync(entry).size === 0) {
    throw new Error("compiled harnessd entry apps/daemon/dist/bootstrap/harnessd-main.js is missing");
  }
}

function copyHostTools(resourcesRoot, notes) {
  const gitName = process.platform === "win32" ? "git.exe" : "git";
  // On Windows git.exe runs only with the files around it: a copy of the one file cannot even start a repository.
  // So the whole pinned MinGit folder is shipped, the one a release ships (lib/tools-staging.mjs).
  const minGit = process.platform === "win32" ? path.join(process.env.EF_TOOLS_DIR ?? "", "git") : null;
  if (minGit !== null && (!process.env.EF_TOOLS_DIR || !fs.existsSync(path.join(minGit, "cmd", gitName)))) {
    throw new Error("set EF_TOOLS_DIR to a folder with MinGit in git/ (node scripts/packaging/fetch-release-tools.mjs <folder>)");
  }
  const gitSrc = minGit === null ? findOnPath(gitName) : path.join(minGit, "cmd", gitName);
  if (!gitSrc) {
    throw new Error(`real ${gitName} was not found on PATH`);
  }
  const gitDestDir = path.join(resourcesRoot, "bin", "mingit", "cmd");
  ensureDir(gitDestDir);
  const gitDest = path.join(gitDestDir, gitName);
  if (minGit === null) fs.copyFileSync(gitSrc, gitDest);
  else fs.cpSync(minGit, path.dirname(gitDestDir), { recursive: true, force: true, dereference: true });
  fs.chmodSync(gitDest, 0o755);
  const gitVersion = readToolVersion(gitDest);
  fs.writeFileSync(
    path.join(gitDestDir, "source.json"),
    `${JSON.stringify({ platform: process.platform, binary: gitName, version: gitVersion }, null, 2)}\n`,
    "utf8",
  );
  if (process.platform !== "win32") {
    notes.push(
      "Windows MinGit git.exe was not bundled: this host is not win32. Staged the host git binary at resources/bin/mingit/cmd/git.",
    );
  }
  const leakName = process.platform === "win32" ? "gitleaks.exe" : "gitleaks";
  const leakSrc = findOnPath(leakName);
  if (leakSrc) {
    const leakDest = path.join(resourcesRoot, "bin", leakName);
    fs.copyFileSync(leakSrc, leakDest);
    fs.chmodSync(leakDest, 0o755);
  } else if (process.platform === "win32") {
    throw new Error("gitleaks.exe was not found on PATH");
  } else {
    notes.push(
      "gitleaks was not on PATH. Windows gitleaks.exe was not bundled and no stand-in binary was written.",
    );
  }
}

export function materializeBundledResources(resourcesRoot, notes = []) {
  fs.rmSync(resourcesRoot, { recursive: true, force: true });
  ensureDir(resourcesRoot);
  copyCorpus(resourcesRoot);
  copyOffice(resourcesRoot);
  copyWasm(resourcesRoot);
  copyPolicy(resourcesRoot);
  copyDaemon(resourcesRoot);
  copyHostTools(resourcesRoot, notes);
}

function assertCompiledApps() {
  assertNonEmptyDir(path.join(repoRoot(), "apps", "desktop", "dist"), "apps/desktop/dist");
  assertNonEmptyDir(path.join(repoRoot(), "apps", "renderer", "dist"), "apps/renderer/dist");
  const desktopMain = path.join(repoRoot(), "apps", "desktop", "dist", "index.js");
  if (!fs.existsSync(desktopMain) || fs.statSync(desktopMain).size === 0) {
    throw new Error("apps/desktop/dist/index.js is missing");
  }
  const rendererIndex = path.join(repoRoot(), "apps", "renderer", "dist", "index.js");
  if (!fs.existsSync(rendererIndex) || fs.statSync(rendererIndex).size === 0) {
    throw new Error("apps/renderer/dist/index.js is missing");
  }
}

function resolveElectronBuilderBin() {
  const name = process.platform === "win32" ? "electron-builder.cmd" : "electron-builder";
  const bin = path.join(repoRoot(), "node_modules", ".bin", name);
  if (fs.existsSync(bin)) return bin;
  throw new Error("electron-builder is not installed. Declare it in apps/desktop/package.json and run pnpm install.");
}

function runElectronBuilder(outputRoot, dirOnly, mode, notes) {
  const projectDir = path.join(repoRoot(), "apps", "desktop");
  const config = path.join(desktopBuildRoot(), "electron-builder.yml");
  const cache = path.join(repoRoot(), "node_modules", ".cache", "electron");
  ensureDir(cache);
  const args = [
    `--config=${config}`,
    `--projectDir=${projectDir}`,
    `--config.directories.output=${outputRoot}`,
    `--config.electronDownload.cache=${cache}`,
    "--win",
    "--x64",
  ];
  const buildInstaller = process.platform === "win32" && !dirOnly;
  if (buildInstaller) {
    args.push("nsis");
  } else {
    args.push("--dir");
    if (process.platform !== "win32" && !dirOnly) {
      notes.push(
        "Windows NSIS installer was not launched: host is not win32. electron-builder ran --win --x64 --dir and wrote the unpacked directory. The NSIS target in apps/desktop/build/electron-builder.yml was not replaced.",
      );
    }
  }
  const result = spawnSync(resolveElectronBuilderBin(), args, {
    cwd: repoRoot(),
    encoding: "utf8",
    windowsHide: true,
    shell: process.platform === "win32",
    maxBuffer: 32 * 1024 * 1024,
    env: {
      ...process.env,
      ELECTRON_BUILDER_ALLOW_UNRESOLVED_DEPENDENCIES: "true",
      ...(mode === "unsigned-dev" ? { CSC_IDENTITY_AUTO_DISCOVERY: "false" } : {}),
    },
  });
  if (result.status !== 0) {
    throw new Error(
      `electron-builder failed (exit ${result.status ?? "null"})\n${result.stdout ?? ""}\n${result.stderr ?? ""}`,
    );
  }
  return { builtInstaller: buildInstaller };
}

function findInstaller(outputRoot) {
  if (!fs.existsSync(outputRoot)) return null;
  const matches = fs
    .readdirSync(outputRoot)
    .filter((name) => name.endsWith(".exe") && /setup/i.test(name))
    .map((name) => path.join(outputRoot, name));
  if (matches.length === 0) return null;
  const target = matches[0];
  if (!target) return null;
  return { path: target, bytes: fs.statSync(target).size, kind: "nsis" };
}

function writeLatestYml(outDir, artifactName, sha512, sizeBytes) {
  const yml = [
    "version: 0.0.0",
    "files:",
    `  - url: ${artifactName}`,
    `    sha512: ${sha512}`,
    `    size: ${sizeBytes}`,
    `path: ${artifactName}`,
    `sha512: ${sha512}`,
    `releaseDate: '${new Date().toISOString()}'`,
    "",
  ].join("\n");
  fs.writeFileSync(path.join(outDir, "latest.yml"), yml, "utf8");
}

function directoryByteSize(root) {
  let total = 0;
  for (const file of walkFiles(root)) {
    total += fs.statSync(file).size;
  }
  return total;
}

/**
 * @param {{ mode: 'unsigned-dev' | 'release', dirOnly?: boolean, outputRoot?: string }} options
 */
export async function stageWindowsPackage(options) {
  const mode = options.mode ?? "unsigned-dev";
  const outputRoot = options.outputRoot ?? path.join(desktopBuildRoot(), "dist");
  const notes = [];
  assertCompiledApps();
  const stagedResources = path.join(repoRoot(), "node_modules", ".cache", "ef-harness-packaging", "staged-resources");
  materializeBundledResources(stagedResources, notes);
  fs.rmSync(outputRoot, { recursive: true, force: true });
  ensureDir(outputRoot);
  const builder = runElectronBuilder(outputRoot, options.dirOnly === true, mode, notes);
  const unpacked = winUnpackedDir(outputRoot);
  const asarPath = path.join(unpacked, "resources", "app.asar");
  if (!fs.existsSync(asarPath)) {
    throw new Error(`electron-builder did not write ${asarPath}`);
  }
  const compiled = assertCompiledApplicationAsar(asarPath);
  if (!compiled.ok) {
    throw new Error(compiled.issues.join("\n"));
  }
  const resourcesRoot = path.join(unpacked, "resources");
  writeIntegrityManifest(resourcesRoot, { mode });
  writeSbomAndChecksums(unpacked, { appVersion: "0.0.0-dev" });
  const unpackedBytes = directoryByteSize(unpacked);
  let installer = null;
  if (builder.builtInstaller) {
    installer = findInstaller(outputRoot);
    if (!installer) {
      throw new Error("electron-builder NSIS target did not produce a setup executable");
    }
    if (installer.bytes >= INSTALLER_BUDGET_BYTES) {
      throw new Error(`NSIS artifact exceeds ${INSTALLER_BUDGET_BYTES} bytes (${installer.bytes})`);
    }
    const hash = crypto.createHash("sha512");
    hash.update(fs.readFileSync(installer.path));
    writeLatestYml(outputRoot, path.basename(installer.path), hash.digest("base64"), installer.bytes);
  }
  fs.writeFileSync(
    path.join(outputRoot, "build-report.json"),
    `${JSON.stringify(
      {
        mode,
        producer: "electron-builder",
        config: path.join(desktopBuildRoot(), "electron-builder.yml"),
        unpackedRoot: unpacked,
        unpackedBytes,
        installer,
        notes,
        host: { platform: process.platform, release: os.release() },
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
  return { unpacked, outputRoot, unpackedBytes, installer, notes };
}
