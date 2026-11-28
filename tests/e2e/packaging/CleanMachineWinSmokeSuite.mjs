import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { verifyBundledBinaryIntegrity } from "../../../scripts/packaging/lib/integrity-manifest.mjs";
import { repoRoot } from "../../../scripts/packaging/lib/paths.mjs";
import { stageWindowsPackage } from "../../../scripts/packaging/lib/staging.mjs";

const UNICODE_PROFILE = "Temp Test Üser";
const WASM_MAGIC = Buffer.from([0x00, 0x61, 0x73, 0x6d]);

function readMagic(filePath) {
  const handle = fs.openSync(filePath, "r");
  try {
    const magic = Buffer.alloc(4);
    fs.readSync(handle, magic, 0, 4, 0);
    return magic;
  } finally {
    fs.closeSync(handle);
  }
}

function walkFiles(rootDir) {
  const out = [];
  if (!fs.existsSync(rootDir)) return out;
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    const full = path.join(rootDir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

export class CleanMachineWinSmokeSuite {
  static defaultRoot() {
    return repoRoot();
  }

  constructor(root = CleanMachineWinSmokeSuite.defaultRoot()) {
    this.root = root;
    this.tempDirs = [];
  }

  dispose() {
    for (const dir of this.tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  async ensurePackage(outputRoot) {
    const out = outputRoot ?? path.join(this.root, "apps", "desktop", "build", "dist", "e2e-smoke");
    const unpacked = path.join(out, "win-unpacked");
    if (!fs.existsSync(path.join(unpacked, "resources", "integrity-manifest.json"))) {
      await stageWindowsPackage({ mode: "unsigned-dev", dirOnly: true, outputRoot: out });
    }
    return { outputRoot: out, unpacked };
  }

  isolatedProfileDir() {
    const base = path.join(os.tmpdir(), "ef-harness-packaging-smoke");
    const profile = path.join(base, UNICODE_PROFILE, "ef harness");
    fs.mkdirSync(profile, { recursive: true });
    this.tempDirs.push(base);
    return profile;
  }

  bundledGit(unpacked) {
    const cmd = path.join(unpacked, "resources", "bin", "mingit", "cmd");
    const name = process.platform === "win32" ? "git.exe" : "git";
    const binary = path.join(cmd, name);
    return fs.existsSync(binary) ? binary : null;
  }

  mingitInit(unpacked, workDir) {
    const git = this.bundledGit(unpacked);
    if (!git) return { ok: false, stdout: "bundled git missing" };
    fs.mkdirSync(workDir, { recursive: true });
    const init = spawnSync(git, ["init"], { cwd: workDir, encoding: "utf8", windowsHide: true });
    const status = spawnSync(git, ["status"], { cwd: workDir, encoding: "utf8", windowsHide: true });
    return {
      ok: init.status === 0 && status.status === 0,
      stdout: `${init.stdout ?? ""}\n${status.stdout ?? ""}`,
    };
  }

  dpapiRoundTrip() {
    if (process.platform !== "win32") {
      return { ok: true, skipped: true };
    }
    const script = [
      "Add-Type -AssemblyName System.Security",
      "$p=[System.Text.Encoding]::UTF8.GetBytes('ef-harness-packaging-smoke')",
      "$c=[System.Security.Cryptography.ProtectedData]::Protect($p,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser)",
      "$o=[System.Security.Cryptography.ProtectedData]::Unprotect($c,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser)",
      "$t=[System.Text.Encoding]::UTF8.GetString($o)",
      "if ($t -ne 'ef-harness-packaging-smoke') { exit 2 }",
    ].join("; ");
    const result = spawnSync(
      "powershell",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script],
      { encoding: "utf8", windowsHide: true },
    );
    return { ok: result.status === 0, skipped: false, stderr: result.stderr };
  }

  inspectWindowsExecutable(unpacked) {
    const exe = path.join(unpacked, "EF Harness.exe");
    if (!fs.existsSync(exe)) {
      return { ok: false, launchMs: 0, reason: "EF Harness.exe is missing" };
    }
    const magic = readMagic(exe);
    const size = fs.statSync(exe).size;
    const pe = magic.subarray(0, 2).equals(Buffer.from("MZ"));
    const stub = magic.subarray(0, 4).toString("latin1") === "MZEF";
    if (size < 1024 * 1024 || !pe || stub) {
      return { ok: false, launchMs: 0, reason: "EF Harness.exe is not the electron-builder executable" };
    }
    if (process.platform !== "win32") {
      return {
        ok: true,
        launchMs: 0,
        skipped: true,
        reason: "Windows executable was not launched on this host",
      };
    }
    const started = performance.now();
    const child = spawnSync(exe, [], {
      cwd: unpacked,
      encoding: "utf8",
      timeout: 3000,
      windowsHide: true,
    });
    return {
      ok: child.error?.code !== "ENOENT",
      launchMs: performance.now() - started,
      skipped: false,
      reason: child.error ? String(child.error.message) : "",
    };
  }

  async runAll(options = {}) {
    const { outputRoot, unpacked } = await this.ensurePackage(options.outputRoot);
    const profile = this.isolatedProfileDir();
    const resources = path.join(unpacked, "resources");
    const issues = [];
    const integrity = verifyBundledBinaryIntegrity(resources);
    if (integrity.percent !== 100) issues.push(`integrity ${integrity.percent}%`);
    const launch = this.inspectWindowsExecutable(unpacked);
    if (!launch.ok) issues.push(launch.reason);
    if (!launch.skipped && launch.launchMs >= 4000) {
      issues.push(`cold launch ${Math.round(launch.launchMs)}ms >= 4000ms`);
    }
    const harnessd = path.join(resources, "bin", "harnessd", "bootstrap", "harnessd-main.js");
    if (!fs.existsSync(harnessd) || fs.statSync(harnessd).size === 0) {
      issues.push("compiled harnessd entry is missing");
    } else {
      const text = fs.readFileSync(harnessd, "utf8");
      if (!text.includes("createHarnessDaemon")) issues.push("harnessd entry is not the compiled daemon");
    }
    const repoDir = path.join(profile, "repos", "smoke-init");
    const mingit = this.mingitInit(unpacked, repoDir);
    if (!mingit.ok) issues.push("bundled git init/status failed");
    const dpapi = this.dpapiRoundTrip();
    if (!dpapi.ok && !dpapi.skipped) issues.push("DPAPI round-trip failed");
    const skill = path.join(resources, "corpus", "skills", "m2", "infer-or-ask", "SKILL.md");
    if (!fs.existsSync(skill) || fs.statSync(skill).size === 0) {
      issues.push("bundled infer-or-ask skill is missing");
    }
    const skillCount = walkFiles(path.join(resources, "corpus", "skills")).filter((file) =>
      file.endsWith("SKILL.md"),
    ).length;
    if (skillCount < 6) issues.push(`expected bundled skills, saw ${skillCount}`);
    for (const rel of ["office/cozy-office-atlas.png", "wasm/z3.wasm", "wasm/tree-sitter-typescript.wasm"]) {
      const full = path.join(resources, rel);
      if (!fs.existsSync(full) || fs.statSync(full).size < 1024) issues.push(`missing real ${rel}`);
    }
    const z3 = path.join(resources, "wasm", "z3.wasm");
    if (fs.existsSync(z3) && !readMagic(z3).equals(WASM_MAGIC)) issues.push("z3.wasm is not a wasm module");
    for (const file of walkFiles(unpacked)) {
      if (fs.statSync(file).size > 4096) continue;
      const text = fs.readFileSync(file);
      if (text.includes(Buffer.from("MZEFHARNESS")) || text.includes(Buffer.from("MZGITLEAKS")) || text.includes(Buffer.from("WASMSTUB"))) {
        issues.push(`stub marker in ${path.relative(unpacked, file)}`);
      }
    }
    return {
      ok: issues.length === 0,
      issues,
      launchMs: launch.launchMs,
      outputRoot,
      unpacked,
      integrityPercent: integrity.percent,
      dpapi,
    };
  }

  static formatIssues(issues) {
    return issues.map((item) => `- ${item}`).join("\n");
  }
}
