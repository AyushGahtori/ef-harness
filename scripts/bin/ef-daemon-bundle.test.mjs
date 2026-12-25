// covers: AREA-TOOLING — ef starts the daemon bundle when it is at least as new as dist (EF_DAEMON_UNBUNDLED=1 forces dist), and rebuilds the bundle when dist is newer without ever blocking the launch
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bundleDaemon } from "../../apps/daemon/scripts/bundle-daemon.mjs";
import { ensureFreshDevBuilds, preferDaemonBundle, rebuildDaemonBundle, resolveDaemonEntry, runDaemonBuild } from "./ef.mjs";

let root;

/** Writes a file and sets its mtime in ms, so the tests never depend on the real clock. */
function touch(file, mtimeMs) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "x");
  fs.utimesSync(file, mtimeMs / 1000, mtimeMs / 1000);
}

const ON = { EF_DAEMON_BUNDLED: "1" };

function layout({ distMs, bundleMs }) {
  const repoRoot = path.join(root, "repo");
  const dist = path.join(repoRoot, "apps", "daemon", "dist", "bootstrap", "harnessd-main.js");
  const bundle = path.join(repoRoot, "apps", "daemon", "dist-bundle", "harnessd.mjs");
  touch(dist, distMs);
  // The last successful daemon build (tsc writes this on every build); sources newer than it make the backend stale.
  touch(path.join(repoRoot, "apps", "daemon", "dist", ".tsbuildinfo"), distMs);
  if (bundleMs !== null) touch(bundle, bundleMs);
  return { repoRoot, dist, bundle };
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-bundle-"));
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("preferDaemonBundle", () => {
  it("uses the bundle when it is newer than dist", () => {
    const { repoRoot, dist, bundle } = layout({ distMs: 1000, bundleMs: 2000 });
    expect(preferDaemonBundle({ distEntry: dist, repoRoot, env: {} })).toBe(bundle);
  });

  it("uses the bundle when it is exactly as new as dist", () => {
    const { repoRoot, dist, bundle } = layout({ distMs: 1500, bundleMs: 1500 });
    expect(preferDaemonBundle({ distEntry: dist, repoRoot, env: {} })).toBe(bundle);
  });

  it("uses dist when the bundle is older than dist", () => {
    const { repoRoot, dist } = layout({ distMs: 2000, bundleMs: 1000 });
    expect(preferDaemonBundle({ distEntry: dist, repoRoot, env: {} })).toBe(dist);
  });

  it("uses dist when a source is newer than the bundle, as after a checkout", () => {
    const { repoRoot, dist } = layout({ distMs: 1000, bundleMs: 2000 });
    touch(path.join(repoRoot, "packages", "ipc", "src", "index.ts"), 3000);
    expect(preferDaemonBundle({ distEntry: dist, repoRoot, env: {} })).toBe(dist);
  });

  it("leaves no old bundle behind when bundling fails", async () => {
    const outDir = path.join(root, "dist-bundle");
    touch(path.join(outDir, "harnessd.mjs"), 1000);
    await expect(bundleDaemon({ outDir, daemonDir: path.join(root, "not-built"), skipBuild: true })).rejects.toThrow(/dist is not built/);
    expect(fs.existsSync(path.join(outDir, "harnessd.mjs"))).toBe(false);
  });

  it("uses dist when there is no bundle", () => {
    const { repoRoot, dist } = layout({ distMs: 1000, bundleMs: null });
    expect(preferDaemonBundle({ distEntry: dist, repoRoot, env: {} })).toBe(dist);
  });

  it("uses dist when a built package is newer than the bundle that holds it", () => {
    const { repoRoot, dist, bundle } = layout({ distMs: 1000, bundleMs: 2000 });
    touch(path.join(repoRoot, "packages", "db", "dist", ".tsbuildinfo"), 3000);
    expect(preferDaemonBundle({ distEntry: dist, repoRoot, env: ON })).toBe(dist);
    touch(path.join(repoRoot, "packages", "db", "dist", ".tsbuildinfo"), 1500);
    expect(preferDaemonBundle({ distEntry: dist, repoRoot, env: {} })).toBe(bundle);
  });

  it("EF_DAEMON_UNBUNDLED=1 forces dist even when the bundle is newer", () => {
    const { repoRoot, dist } = layout({ distMs: 1000, bundleMs: 2000 });
    expect(preferDaemonBundle({ distEntry: dist, repoRoot, env: { EF_DAEMON_BUNDLED: "1", EF_DAEMON_UNBUNDLED: "1" } })).toBe(dist);
  });
});

describe("resolveDaemonEntry", () => {
  it("prefers the bundle through the same rule when no explicit entry is set", () => {
    const { repoRoot, bundle } = layout({ distMs: 1000, bundleMs: 2000 });
    expect(resolveDaemonEntry({ env: ON, repoRoot })).toBe(bundle);
  });

  it("uses dist when EF_DAEMON_UNBUNDLED=1, even when the bundle is newer", () => {
    const { repoRoot, dist } = layout({ distMs: 1000, bundleMs: 2000 });
    expect(resolveDaemonEntry({ env: { EF_DAEMON_UNBUNDLED: "1" }, repoRoot })).toBe(dist);
  });

  it("an explicit EF_HARNESS_DAEMON_ENTRY is used as given", () => {
    const { repoRoot, dist } = layout({ distMs: 1000, bundleMs: 2000 });
    expect(resolveDaemonEntry({ env: { EF_HARNESS_DAEMON_ENTRY: dist }, repoRoot })).toBe(dist);
  });
});

describe("ensureFreshDevBuilds: daemon bundle", () => {
  function devFixture({ distMs, bundleMs }) {
    const repoRoot = path.join(root, "repo");
    const desktopDir = path.join(root, "fork", "packages", "desktop");
    const plugin = path.join(repoRoot, "apps", "opencode-plugin");
    touch(path.join(plugin, "src", "a.ts"), 1000);
    touch(path.join(plugin, "dist", "gui-experimental.cjs"), 2000);
    touch(path.join(plugin, "dist", "server", "index.js"), 2000);
    touch(path.join(desktopDir, "src", "main.ts"), 1000);
    touch(path.join(desktopDir, "out", "main", "index.js"), 2000);
    const { dist } = layout({ distMs, bundleMs });
    return { repoRoot, desktopDir, dist };
  }

  it("rebuilds the backend when dist is newer than the bundle, and says so", () => {
    const { repoRoot, desktopDir } = devFixture({ distMs: 3000, bundleMs: 1000 });
    const lines = [];
    const rebuilt = [];
    const result = ensureFreshDevBuilds({
      repoRoot,
      desktopDir,
      out: (line) => lines.push(line),
      rebuild: () => true,
      rebuildBundle: (dir) => {
        rebuilt.push(dir);
        return true;
      },
    });
    expect(rebuilt).toEqual([path.join(repoRoot, "apps", "daemon")]);
    expect(lines).toContain("Rebuilding EF backend…");
    expect(result.bundleRebuilt).toBe(true);
  });

  it("rebuilds the backend when a daemon source is newer than the last build, even if the bundle is newer than dist", () => {
    const { repoRoot, desktopDir } = devFixture({ distMs: 1000, bundleMs: 3000 });
    touch(path.join(repoRoot, "apps", "daemon", "src", "bootstrap", "x.ts"), 5000);
    const rebuilt = [];
    ensureFreshDevBuilds({ repoRoot, desktopDir, rebuild: () => true, rebuildBundle: () => (rebuilt.push(1), true) });
    expect(rebuilt).toEqual([1]);
  });

  it("a package source newer than the last build also makes the backend stale", () => {
    const { repoRoot, desktopDir } = devFixture({ distMs: 1000, bundleMs: 3000 });
    touch(path.join(repoRoot, "packages", "governor", "src", "vault.ts"), 5000);
    const rebuilt = [];
    ensureFreshDevBuilds({ repoRoot, desktopDir, rebuild: () => true, rebuildBundle: () => (rebuilt.push(1), true) });
    expect(rebuilt).toEqual([1]);
  });

  it("with no daemon dist at all, the backend check is skipped (nothing to compare)", () => {
    const repoRoot = path.join(root, "repo");
    const desktopDir = path.join(root, "fork", "packages", "desktop");
    touch(path.join(repoRoot, "apps", "daemon", "src", "x.ts"), 5000);
    touch(path.join(repoRoot, "apps", "opencode-plugin", "src", "a.ts"), 1000);
    touch(path.join(repoRoot, "apps", "opencode-plugin", "dist", "gui-experimental.cjs"), 2000);
    touch(path.join(repoRoot, "apps", "opencode-plugin", "dist", "server", "index.js"), 2000);
    touch(path.join(desktopDir, "src", "main.ts"), 1000);
    touch(path.join(desktopDir, "out", "main", "index.js"), 2000);
    const rebuilt = [];
    const result = ensureFreshDevBuilds({ repoRoot, desktopDir, rebuild: () => true, rebuildBundle: () => (rebuilt.push(1), true) });
    expect(rebuilt).toEqual([]);
    expect(result.bundleRebuilt).toBe(false);
  });

  it("does not rebuild the bundle when it is already newer than dist", () => {
    const { repoRoot, desktopDir } = devFixture({ distMs: 1000, bundleMs: 3000 });
    const rebuilt = [];
    ensureFreshDevBuilds({ repoRoot, desktopDir, rebuild: () => true, rebuildBundle: () => (rebuilt.push(1), true) });
    expect(rebuilt).toEqual([]);
  });

  it("a failed bundle rebuild warns and never blocks the launch", () => {
    const { repoRoot, desktopDir } = devFixture({ distMs: 3000, bundleMs: 1000 });
    const lines = [];
    let result;
    expect(() => {
      result = ensureFreshDevBuilds({
        repoRoot,
        desktopDir,
        out: (line) => lines.push(line),
        rebuild: () => true,
        rebuildBundle: () => false,
      });
    }).not.toThrow();
    expect(result.bundleRebuilt).toBe(false);
    expect(lines.join("\n")).toContain("the launch uses dist");
  });
});

/** A repo whose daemon source is newer than the last build (so the backend is stale), with a temp profile for the stamp. */
function staleBackend() {
  const repoRoot = path.join(root, "repo");
  const desktopDir = path.join(root, "fork", "packages", "desktop");
  const plugin = path.join(repoRoot, "apps", "opencode-plugin");
  touch(path.join(plugin, "src", "a.ts"), 1000);
  touch(path.join(plugin, "dist", "gui-experimental.cjs"), 2000);
  touch(path.join(plugin, "dist", "server", "index.js"), 2000);
  touch(path.join(desktopDir, "src", "main.ts"), 1000);
  touch(path.join(desktopDir, "out", "main", "index.js"), 2000);
  layout({ distMs: 1000, bundleMs: 3000 });
  touch(path.join(repoRoot, "apps", "daemon", "src", "bootstrap", "x.ts"), 5000);
  const profileDir = path.join(root, "profile");
  return { repoRoot, desktopDir, profileDir, stampFile: path.join(profileDir, "cache", "backend-build-failed.json") };
}

const TSC_ERROR = "apps/daemon/src/bootstrap/x.ts(1,1): error TS2322: boom";

describe("backend build failure stamp", () => {
  it("a failed backend build is stamped, and the next launch skips the rebuild with one warning", () => {
    const { repoRoot, desktopDir, profileDir, stampFile } = staleBackend();
    const failing = { bundled: false, buildErrors: [TSC_ERROR] };
    let calls = 0;
    ensureFreshDevBuilds({ repoRoot, desktopDir, profileDir, rebuild: () => true, rebuildBundle: () => (calls++, failing) });
    expect(calls).toBe(1);
    const stamp = JSON.parse(fs.readFileSync(stampFile, "utf8"));
    expect(stamp.newestSourceMs).toBe(5000);
    expect(stamp.errors).toEqual([TSC_ERROR]);

    const second = [];
    ensureFreshDevBuilds({
      repoRoot,
      desktopDir,
      profileDir,
      out: (line) => second.push(line),
      rebuild: () => true,
      rebuildBundle: () => (calls++, failing),
    });
    expect(calls).toBe(1);
    expect(second).toEqual(["Backend sources have build errors; using the last good build"]);
  });

  it("a source change after the failed build retries the rebuild, and a clean build clears the stamp", () => {
    const { repoRoot, desktopDir, profileDir, stampFile } = staleBackend();
    let calls = 0;
    ensureFreshDevBuilds({ repoRoot, desktopDir, profileDir, rebuild: () => true, rebuildBundle: () => (calls++, { bundled: false, buildErrors: [TSC_ERROR] }) });
    expect(fs.existsSync(stampFile)).toBe(true);
    touch(path.join(repoRoot, "apps", "daemon", "src", "bootstrap", "x.ts"), 9000);
    const result = ensureFreshDevBuilds({
      repoRoot,
      desktopDir,
      profileDir,
      rebuild: () => true,
      rebuildBundle: () => (calls++, { bundled: true, buildErrors: null }),
    });
    expect(calls).toBe(2);
    expect(result.bundleRebuilt).toBe(true);
    expect(fs.existsSync(stampFile)).toBe(false);
  });

  it("a build with errors that still emitted is bundled, with a warning, and stamped so the next launch does not rerun tsc", () => {
    const { repoRoot, desktopDir, profileDir, stampFile } = staleBackend();
    const lines = [];
    let calls = 0;
    const emitted = { bundled: true, buildErrors: [TSC_ERROR] };
    const result = ensureFreshDevBuilds({
      repoRoot,
      desktopDir,
      profileDir,
      out: (line) => lines.push(line),
      rebuild: () => true,
      rebuildBundle: () => (calls++, emitted),
    });
    expect(result.bundleRebuilt).toBe(true);
    expect(lines.join("\n")).toContain("bundled the build it emitted");
    expect(fs.existsSync(stampFile)).toBe(true);
    ensureFreshDevBuilds({ repoRoot, desktopDir, profileDir, rebuild: () => true, rebuildBundle: () => (calls++, emitted) });
    expect(calls).toBe(1);
  });

  it("without a profile dir nothing is stamped (the stamp never lands in a real profile by accident)", () => {
    const { repoRoot, desktopDir, profileDir } = staleBackend();
    ensureFreshDevBuilds({ repoRoot, desktopDir, rebuild: () => true, rebuildBundle: () => ({ bundled: false, buildErrors: [TSC_ERROR] }) });
    expect(fs.existsSync(path.join(profileDir, "cache"))).toBe(false);
  });
});

describe("runDaemonBuild and rebuildDaemonBundle", () => {
  const daemonDir = () => path.join(root, "daemon");
  const entry = () => path.join(daemonDir(), "dist", "bootstrap", "harnessd-main.js");

  it("a failed run that wrote the entry in this run is emitted; one that wrote nothing is not", () => {
    touch(entry(), 1000);
    const failing = () => ({ status: 2, stdout: `${TSC_ERROR}\n`, stderr: "" });
    const moved = runDaemonBuild(daemonDir(), {
      run: () => {
        touch(entry(), 2000);
        return failing();
      },
    });
    expect(moved).toMatchObject({ ok: false, emitted: true, errors: [TSC_ERROR] });
    const kept = runDaemonBuild(daemonDir(), { run: failing });
    expect(kept).toMatchObject({ ok: false, emitted: false });
  });

  it("a clean run is ok", () => {
    touch(entry(), 1000);
    expect(runDaemonBuild(daemonDir(), { run: () => ({ status: 0, stdout: "", stderr: "" }) })).toMatchObject({ ok: true, emitted: true });
  });

  it("rebuildDaemonBundle never runs the bundle step when the build failed without emitting", () => {
    touch(entry(), 1000);
    const calls = [];
    const outcome = rebuildDaemonBundle(daemonDir(), {
      run: (cmd, args) => {
        calls.push(args);
        return { status: 2, stdout: `${TSC_ERROR}\n`, stderr: "" };
      },
    });
    expect(outcome.bundled).toBe(false);
    expect(calls).toHaveLength(1);
    expect(outcome.buildErrors).toEqual([TSC_ERROR]);
  });

  it("rebuildDaemonBundle bundles with --skip-build after an emitted build with errors", () => {
    touch(entry(), 1000);
    const calls = [];
    const outcome = rebuildDaemonBundle(daemonDir(), {
      run: (cmd, args) => {
        calls.push(args);
        if (args.includes("--skip-build")) return { status: 0 };
        touch(entry(), 2000);
        return { status: 2, stdout: `${TSC_ERROR}\n`, stderr: "" };
      },
    });
    expect(calls).toHaveLength(2);
    expect(calls[1]).toContain("--skip-build");
    expect(outcome).toEqual({ bundled: true, buildErrors: [TSC_ERROR] });
  });
});
