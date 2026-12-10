// covers: AREA-TOOLING — ef gives the daemon a V8 compile cache under its profile, keeps a value the user set, and never fails a launch over the cache folder
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { daemonCompileCacheEnv } from "./ef.mjs";

let dir = "";
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-compile-cache-cli-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("daemonCompileCacheEnv (ef)", () => {
  it("points NODE_COMPILE_CACHE at <profile>/cache/v8 and creates it", () => {
    expect(daemonCompileCacheEnv(dir, {})).toEqual({ NODE_COMPILE_CACHE: path.join(dir, "cache", "v8") });
    expect(fs.statSync(path.join(dir, "cache", "v8")).isDirectory()).toBe(true);
  });

  it("keeps a value the user set", () => {
    expect(daemonCompileCacheEnv(dir, { NODE_COMPILE_CACHE: "D:/my-cache" })).toEqual({});
  });

  it("never throws when the folder cannot be created", () => {
    fs.writeFileSync(path.join(dir, "cache"), "blocker");
    expect(() => daemonCompileCacheEnv(dir, {})).not.toThrow();
  });
});
