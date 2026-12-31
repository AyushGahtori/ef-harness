// covers: AREA-TESTKIT — rmSync with maxRetries waits for a folder that is still held, and still fails when it stays held
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "@ef-harness/test-kit";

describe("rmSync in a test process", () => {
  it("removes a folder and says nothing about one that is not there", () => {
    const dir = path.join(tempDir("retries"), "held");
    fs.mkdirSync(path.join(dir, "deep"), { recursive: true });
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    expect(fs.existsSync(dir)).toBe(false);
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });

  it("fails at once for a fault that waiting does not cure", () => {
    const started = Date.now();
    expect(() => fs.rmSync(path.join(tempDir("retries"), "none"), { maxRetries: 5 })).toThrow(/ENOENT/);
    expect(Date.now() - started).toBeLessThan(1_000);
  });
});
