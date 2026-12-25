// covers: AREA-PLUGIN — the plugin starts the daemon bundle when it is at least as new as dist (EF_DAEMON_UNBUNDLED=1 forces dist), and the bundle keeps dist's version stamp
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findDaemonEntry, preferBundle, stampForEntry } from "../src/server/config.js";

let root: string;

function touch(file: string, mtimeMs: number, body = "x"): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
  fs.utimesSync(file, mtimeMs / 1000, mtimeMs / 1000);
}

function daemon(distMs: number, bundleMs: number | null) {
  const daemonDir = path.join(root, "repo", "apps", "daemon");
  const dist = path.join(daemonDir, "dist", "bootstrap", "harnessd-main.js");
  const bundle = path.join(daemonDir, "dist-bundle", "harnessd.mjs");
  touch(dist, distMs);
  touch(path.join(daemonDir, "dist", "bootstrap", "paths.js"), distMs, "export const p = 1;");
  if (bundleMs !== null) touch(bundle, bundleMs);
  return { dist, bundle, daemonDir };
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-plugin-bundle-"));
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

const OPT_IN = { EF_DAEMON_BUNDLED: "1" };

describe("preferBundle", () => {
  it("is on by default", () => {
    const { dist, bundle } = daemon(1000, 2000);
    expect(preferBundle(dist, {})).toBe(bundle);
  });

  it("EF_DAEMON_BUNDLED=1 uses the bundle when it is newer than the dist entry", () => {
    const { dist, bundle } = daemon(1000, 2000);
    expect(preferBundle(dist, OPT_IN)).toBe(bundle);
  });

  it("with the opt-in, uses dist when the bundle is older, or missing", () => {
    const older = daemon(2000, 1000);
    expect(preferBundle(older.dist, OPT_IN)).toBe(older.dist);
    fs.rmSync(path.join(root, "repo"), { recursive: true, force: true });
    const missing = daemon(1000, null);
    expect(preferBundle(missing.dist, OPT_IN)).toBe(missing.dist);
  });

  it("uses dist when a source is newer than the bundle, as after a checkout", () => {
    const { dist, daemonDir } = daemon(1000, 2000);
    touch(path.join(daemonDir, "src", "bootstrap", "harnessd-main.ts"), 3000);
    expect(preferBundle(dist, {})).toBe(dist);
  });

  it("EF_DAEMON_UNBUNDLED=1 forces dist even with the opt-in and a newer bundle", () => {
    const { dist } = daemon(1000, 2000);
    expect(preferBundle(dist, { ...OPT_IN, EF_DAEMON_UNBUNDLED: "1" })).toBe(dist);
  });

  it("never changes an entry that is not the apps/daemon dist entry (packaged layout)", () => {
    const packaged = path.join(root, "resources", "harnessd", "app", "harnessd-main.js");
    touch(packaged, 1000);
    touch(path.join(root, "resources", "harnessd", "app", "dist-bundle", "harnessd.mjs"), 2000);
    expect(preferBundle(packaged, {})).toBe(packaged);
  });
});

describe("findDaemonEntry and the version stamp", () => {
  it("findDaemonEntry returns the bundle when it is preferred, and the stamp still comes from dist", () => {
    const { bundle, daemonDir } = daemon(1000, 2000);
    const found = findDaemonEntry([path.join(root, "repo")], OPT_IN);
    expect(found).toBe(bundle);
    // The bundle has no paths.js beside it; the stamp is the dist build's, so the version does not change with the bundle.
    expect(stampForEntry(bundle)).toBe(stampForEntry(path.join(daemonDir, "dist", "bootstrap", "harnessd-main.js")));
  });

  it("findDaemonEntry returns the bundle by default, and dist when EF_DAEMON_UNBUNDLED=1", () => {
    const { dist, bundle } = daemon(1000, 2000);
    expect(findDaemonEntry([path.join(root, "repo")], {})).toBe(bundle);
    expect(findDaemonEntry([path.join(root, "repo")], { ...OPT_IN, EF_DAEMON_UNBUNDLED: "1" })).toBe(dist);
  });
});
