// covers: AREA-TOOLING — ef rebuilds a stale plugin before a dev launch, refuses a stale desktop build with the build command (unless EF_ALLOW_STALE=1), and never scans node_modules
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EfLaunchError, buildStaleness, ensureFreshDevBuilds, firstFileNewerThan } from "./ef.mjs";

let root;

/** Writes a file and sets its mtime (in ms, like statSync().mtimeMs), so the tests never depend on the real clock. */
function touch(file, mtimeMs) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "x");
  fs.utimesSync(file, mtimeMs / 1000, mtimeMs / 1000);
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-stale-"));
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("firstFileNewerThan", () => {
  it("returns the first source file newer than the threshold", () => {
    const src = path.join(root, "src");
    touch(path.join(src, "a.ts"), 1000);
    touch(path.join(src, "deep", "b.ts"), 3000);
    expect(firstFileNewerThan(src, 2000)).toBe(path.join(src, "deep", "b.ts"));
  });

  it("returns null when every source file is older", () => {
    const src = path.join(root, "src");
    touch(path.join(src, "a.ts"), 1000);
    expect(firstFileNewerThan(src, 2000)).toBeNull();
  });

  it("never looks inside node_modules", () => {
    const src = path.join(root, "src");
    touch(path.join(src, "node_modules", "pkg", "index.ts"), 9000);
    touch(path.join(src, "a.ts"), 1000);
    expect(firstFileNewerThan(src, 2000)).toBeNull();
  });
});

describe("buildStaleness", () => {
  it("is stale when an output is missing", () => {
    const src = path.join(root, "src");
    touch(path.join(src, "a.ts"), 1000);
    const out = path.join(root, "out", "main", "index.js");
    expect(buildStaleness({ srcDir: src, outputs: [out] })).toEqual({ stale: true, reason: "missing", file: out });
  });

  it("is stale when a source is newer than the oldest output, and names that source", () => {
    const src = path.join(root, "src");
    const out = path.join(root, "out", "main", "index.js");
    touch(out, 2000);
    touch(path.join(src, "changed.ts"), 5000);
    expect(buildStaleness({ srcDir: src, outputs: [out] })).toEqual({
      stale: true,
      reason: "newer-source",
      file: path.join(src, "changed.ts"),
    });
  });

  it("is fresh when every output is newer than every source", () => {
    const src = path.join(root, "src");
    const out = path.join(root, "out", "main", "index.js");
    touch(path.join(src, "a.ts"), 1000);
    touch(out, 2000);
    expect(buildStaleness({ srcDir: src, outputs: [out] })).toEqual({ stale: false });
  });
});

describe("buildStaleness with a build stamp", () => {
  it("is fresh after a whole build even when one output was not rewritten", () => {
    const src = path.join(root, "src");
    const gui = path.join(root, "dist", "gui.cjs");
    const server = path.join(root, "dist", "server.js");
    const stamp = path.join(root, "dist", ".ef-built");
    touch(server, 1000);
    touch(path.join(src, "panel.tsx"), 2000);
    touch(gui, 3000);
    expect(buildStaleness({ srcDir: src, outputs: [gui, server] })).toMatchObject({ stale: true });
    touch(stamp, 3000);
    expect(buildStaleness({ srcDir: src, outputs: [gui, server], stamp })).toEqual({ stale: false });
    touch(path.join(src, "panel.tsx"), 4000);
    expect(buildStaleness({ srcDir: src, outputs: [gui, server], stamp })).toMatchObject({ stale: true, reason: "newer-source" });
  });
});

describe("ensureFreshDevBuilds", () => {
  function fixture({ pluginStale, desktopStale }) {
    const repoRoot = path.join(root, "repo");
    const desktopDir = path.join(root, "fork", "packages", "desktop");
    const plugin = path.join(repoRoot, "apps", "opencode-plugin");
    const pluginOut = [path.join(plugin, "dist", "gui-experimental.cjs"), path.join(plugin, "dist", "server", "index.js")];
    touch(path.join(plugin, "src", "a.ts"), pluginStale ? 9000 : 1000);
    pluginOut.forEach((file) => touch(file, 2000));
    touch(path.join(desktopDir, "src", "main.ts"), desktopStale ? 9000 : 1000);
    touch(path.join(desktopDir, "out", "main", "index.js"), 2000);
    return { repoRoot, desktopDir, plugin };
  }

  it("rebuilds a stale plugin and says so", () => {
    const { repoRoot, desktopDir, plugin } = fixture({ pluginStale: true, desktopStale: false });
    const lines = [];
    const rebuilt = [];
    const result = ensureFreshDevBuilds({
      repoRoot,
      desktopDir,
      out: (line) => lines.push(line),
      rebuild: (dir) => {
        rebuilt.push(dir);
        return true;
      },
    });
    expect(lines).toEqual(["Rebuilding EF plugin…"]);
    expect(rebuilt).toEqual([plugin]);
    expect(result).toEqual({ pluginRebuilt: true, bundleRebuilt: false, desktopStale: false });
  });

  it("does not rebuild a fresh plugin", () => {
    const { repoRoot, desktopDir } = fixture({ pluginStale: false, desktopStale: false });
    const rebuilt = [];
    const result = ensureFreshDevBuilds({ repoRoot, desktopDir, rebuild: (dir) => rebuilt.push(dir) });
    expect(rebuilt).toEqual([]);
    expect(result.pluginRebuilt).toBe(false);
  });

  it("a failed plugin build stops the launch with its own code", () => {
    const { repoRoot, desktopDir } = fixture({ pluginStale: true, desktopStale: false });
    expect(() => ensureFreshDevBuilds({ repoRoot, desktopDir, rebuild: () => false })).toThrow(EfLaunchError);
    try {
      ensureFreshDevBuilds({ repoRoot, desktopDir, rebuild: () => false });
    } catch (error) {
      expect(error.code).toBe("PLUGIN_BUILD_FAILED");
    }
  });

  it("refuses a stale desktop build with the exact build command", () => {
    const { repoRoot, desktopDir } = fixture({ pluginStale: false, desktopStale: true });
    let caught;
    try {
      ensureFreshDevBuilds({ repoRoot, desktopDir, env: {}, rebuild: () => true });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(EfLaunchError);
    expect(caught.code).toBe("DESKTOP_BUILD_STALE");
    expect(caught.message).toContain(`cd "${desktopDir}" && bun run build`);
    expect(caught.message).toContain("EF_ALLOW_STALE=1");
  });

  it("EF_ALLOW_STALE=1 launches a stale desktop build with a warning", () => {
    const { repoRoot, desktopDir } = fixture({ pluginStale: false, desktopStale: true });
    const lines = [];
    expect(() =>
      ensureFreshDevBuilds({ repoRoot, desktopDir, env: { EF_ALLOW_STALE: "1" }, out: (line) => lines.push(line), rebuild: () => true }),
    ).not.toThrow();
    expect(lines.join("\n")).toContain("launching anyway because EF_ALLOW_STALE=1");
  });

  it("a missing desktop build is reported as missing, not as older", () => {
    const { repoRoot, desktopDir } = fixture({ pluginStale: false, desktopStale: false });
    fs.rmSync(path.join(desktopDir, "out"), { recursive: true, force: true });
    try {
      ensureFreshDevBuilds({ repoRoot, desktopDir, env: {}, rebuild: () => true });
      throw new Error("expected a throw");
    } catch (error) {
      expect(error.code).toBe("DESKTOP_BUILD_STALE");
      expect(error.message).toContain("desktop build is missing");
    }
  });
});
