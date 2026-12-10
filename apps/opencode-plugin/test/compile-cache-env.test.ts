// covers: AREA-PLUGIN — the daemon gets a V8 compile cache under its profile unless the user set one; a cache folder that cannot be created never blocks the launch
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { daemonCompileCacheEnv } from "../src/server/harnessd/launch.js";

let dir = "";
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-compile-cache-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("daemonCompileCacheEnv", () => {
  it("points NODE_COMPILE_CACHE at <profile>/cache/v8 and creates that folder", () => {
    const env = daemonCompileCacheEnv(dir, {});
    expect(env).toEqual({ NODE_COMPILE_CACHE: path.join(dir, "cache", "v8") });
    expect(fs.statSync(path.join(dir, "cache", "v8")).isDirectory()).toBe(true);
  });

  it("keeps a NODE_COMPILE_CACHE the user already set, and creates nothing", () => {
    expect(daemonCompileCacheEnv(dir, { NODE_COMPILE_CACHE: "D:/my-cache" })).toEqual({});
    expect(fs.existsSync(path.join(dir, "cache"))).toBe(false);
  });

  it("does not throw when the cache folder cannot be created; the launch still gets the variable", () => {
    const blocker = path.join(dir, "cache");
    fs.writeFileSync(blocker, "a file where the cache folder should be");
    expect(() => daemonCompileCacheEnv(dir, {})).not.toThrow();
    expect(daemonCompileCacheEnv(dir, {})).toEqual({ NODE_COMPILE_CACHE: path.join(dir, "cache", "v8") });
  });
});
