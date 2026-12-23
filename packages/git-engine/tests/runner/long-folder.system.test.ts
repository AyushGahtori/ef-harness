// covers: AREA-LIFE — a program that cannot start in a too-long folder is a failed result, never a dead backend
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runProcess } from "../../src/runner/process-runner.js";

describe("a folder path too long for Windows", () => {
  it.runIf(process.platform === "win32")("returns a spawn error and raises nothing", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-long-"));
    const deep = path.join(root, ...Array<string>(5).fill("d".repeat(60)));
    fs.mkdirSync(deep, { recursive: true });
    const stray: unknown[] = [];
    const note = (error: unknown): void => void stray.push(error);
    process.on("uncaughtException", note);
    try {
      const result = await runProcess({ binary: "git", args: ["--version"], cwd: deep, env: process.env, timeoutMs: 10_000 });
      // The pipe errors arrive after the child's own error.
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(result.spawnError?.code).toBe("ENOENT");
      expect(stray).toEqual([]);
    } finally {
      process.off("uncaughtException", note);
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
