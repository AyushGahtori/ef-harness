// covers: AREA-TOOLING — ef shares the plugin's single-flight harnessd spawn lock, and explains "unauthorized" as an admin-shell problem
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SPAWN_LOCK_FILE, acquireSpawnLock, explainPipeError } from "./ef.mjs";

let dir = "";
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-spawn-lock-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("acquireSpawnLock", () => {
  it("refuses a second launcher while a live owner holds it", () => {
    expect(acquireSpawnLock(dir)).not.toBeNull();
    expect(acquireSpawnLock(dir)).toBeNull();
  });
  it("takes over when the owner pid is dead", () => {
    fs.writeFileSync(path.join(dir, SPAWN_LOCK_FILE), JSON.stringify({ pid: 4242, ts: Date.now() }));
    expect(acquireSpawnLock(dir, { alive: () => false })).not.toBeNull();
  });
  it("hands the lock to the daemon pid it spawned", () => {
    acquireSpawnLock(dir).handOver(process.pid + 1000);
    expect(JSON.parse(fs.readFileSync(path.join(dir, SPAWN_LOCK_FILE), "utf8")).pid).toBe(process.pid + 1000);
  });
});

describe("explainPipeError", () => {
  it("adds the non-admin hint to unauthorized only", () => {
    expect(explainPipeError("unauthorized")).toMatch(/non-admin PowerShell/);
    expect(explainPipeError("boom")).toBe("boom");
  });
});
