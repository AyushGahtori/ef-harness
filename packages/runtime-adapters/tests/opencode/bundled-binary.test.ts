// covers: AREA-RUNTIME — bundled ef-cli resolution
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { bundledEfCliCandidates, isUsableBinary, resolveOpenCodeBinaryPath } from "../../src/opencode/spawn.js";

// The adapter prefers the bundled ef-cli(.exe) under process.resourcesPath over any separate OpenCode install, and falls
// back to PATH only when no usable bundled binary exists.
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function tempRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "oc-bundled-"));
  roots.push(root);
  return root;
}

const exeName = (platform: NodeJS.Platform): string => (platform === "win32" ? "ef-cli.exe" : "ef-cli");

describe("bundled ef-cli resolution", () => {
  it("bundled present: resolves the bundled ef-cli before PATH", () => {
    const root = tempRoot();
    const bundled = path.join(root, exeName(process.platform));
    fs.writeFileSync(bundled, "ef-cli test stub", { mode: 0o755 });
    expect(resolveOpenCodeBinaryPath(undefined, { resourcesPath: root, env: {} })).toBe(bundled);
  });

  it("checks resources/ef-cli first (the installed root) and resources/bin second", () => {
    const root = tempRoot();
    const name = exeName(process.platform);
    const rootBinary = path.join(root, name);
    const binBinary = path.join(root, "bin", name);
    fs.mkdirSync(path.dirname(binBinary), { recursive: true });
    fs.writeFileSync(binBinary, "ef-cli bin stub", { mode: 0o755 });
    // Only resources/bin present: the second candidate is used.
    expect(resolveOpenCodeBinaryPath(undefined, { resourcesPath: root, env: {} })).toBe(binBinary);
    // Both present: the root copy wins.
    fs.writeFileSync(rootBinary, "ef-cli root stub", { mode: 0o755 });
    expect(resolveOpenCodeBinaryPath(undefined, { resourcesPath: root, env: {} })).toBe(rootBinary);
    expect(bundledEfCliCandidates({ resourcesPath: root, platform: process.platform })).toEqual([rootBinary, binBinary]);
  });

  it("an unusable root copy falls through to a usable resources/bin copy", () => {
    const root = tempRoot();
    const name = exeName(process.platform);
    fs.writeFileSync(path.join(root, name), "");
    const binBinary = path.join(root, "bin", name);
    fs.mkdirSync(path.dirname(binBinary), { recursive: true });
    fs.writeFileSync(binBinary, "ef-cli bin stub", { mode: 0o755 });
    expect(resolveOpenCodeBinaryPath(undefined, { resourcesPath: root, env: {} })).toBe(binBinary);
  });

  it("bundled missing: falls back to the PATH opencode", () => {
    const root = tempRoot();
    expect(resolveOpenCodeBinaryPath(undefined, { resourcesPath: root, env: {} })).toBe("opencode");
    expect(resolveOpenCodeBinaryPath(undefined, { env: {} })).toBe("opencode");
  });

  it("bundled not executable: a zero-byte stub is skipped and resolution falls back to PATH", () => {
    const root = tempRoot();
    fs.writeFileSync(path.join(root, exeName(process.platform)), "");
    expect(resolveOpenCodeBinaryPath(undefined, { resourcesPath: root, env: {} })).toBe("opencode");
  });

  // Windows has no execute bit: fs.accessSync(X_OK) is an existence check there, so this case runs on POSIX only.
  it.skipIf(process.platform === "win32")("bundled not executable on POSIX: a file without the execute bit is skipped", () => {
    const root = tempRoot();
    const bundled = path.join(root, "ef-cli");
    fs.writeFileSync(bundled, "ef-cli test stub", { mode: 0o644 });
    expect(isUsableBinary(bundled, "linux")).toBe(false);
    expect(resolveOpenCodeBinaryPath(undefined, { resourcesPath: root, platform: "linux", env: {} })).toBe("opencode");
  });

  it("a Windows bundle without an executable extension is not usable", () => {
    const root = tempRoot();
    const bundled = path.join(root, "ef-cli");
    fs.writeFileSync(bundled, "ef-cli test stub");
    expect(isUsableBinary(bundled, "win32")).toBe(false);
    expect(resolveOpenCodeBinaryPath(undefined, { resourcesPath: root, platform: "win32", env: {} })).toBe("opencode");
  });

  it("PATH-only: with no bundle and an injected usable check, the npm global shim wins on Windows, else PATH", () => {
    const appData = tempRoot();
    const shim = path.join(appData, "npm", "opencode.cmd");
    fs.mkdirSync(path.dirname(shim), { recursive: true });
    fs.writeFileSync(shim, "@echo off\n");
    expect(
      resolveOpenCodeBinaryPath(undefined, {
        platform: "win32",
        env: { APPDATA: appData },
        resourcesPath: undefined,
      }),
    ).toBe(shim);
    expect(resolveOpenCodeBinaryPath(undefined, { platform: "linux", env: { APPDATA: appData } })).toBe("opencode");
  });

  it("an explicit configured path and OPENCODE_BINARY still override the bundle", () => {
    const root = tempRoot();
    const bundled = path.join(root, exeName(process.platform));
    fs.writeFileSync(bundled, "ef-cli test stub", { mode: 0o755 });
    expect(resolveOpenCodeBinaryPath("/separate/opencode", { resourcesPath: root, env: {} })).toBe("/separate/opencode");
    expect(resolveOpenCodeBinaryPath(undefined, { resourcesPath: root, env: { OPENCODE_BINARY: "/env/opencode" } })).toBe(
      "/env/opencode",
    );
  });
});
