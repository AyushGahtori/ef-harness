// covers: AREA-DAEMON — the on-open L0 scan runs on a worker thread: the daemon's loop keeps ticking during a large folder scan, a hung scan times out, and a broken worker rejects
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { collectL0InWorker } from "../../src/bootstrap/l0-scan-runner.js";

const BUILT_WORKER = fileURLToPath(new URL("../../dist/bootstrap/l0-scan-worker.js", import.meta.url));
const workerBuilt = fs.existsSync(BUILT_WORKER);

let root: string;

beforeAll(() => {
  if (!workerBuilt) return;
  root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-l0-runner-"));
  const repo = path.join(root, "app");
  for (let i = 0; i < 4000; i += 1) {
    const dir = path.join(repo, "src", `d${i % 40}`);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `f${i}.ts`), `${"const x = process.env.VAR_" + (i % 300) + ";\n".repeat(30)}export const v${i} = ${i};\n`);
  }
  for (let j = 0; j < 4000; j += 1) {
    const dir = path.join(repo, "node_modules", `pkg${j % 200}`);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `i${j}.js`), "module.exports = 1;\n");
  }
  fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
  fs.writeFileSync(path.join(repo, ".git", "HEAD"), "ref: refs/heads/main\n");
}, 180_000);

afterAll(() => {
  if (workerBuilt && root) fs.rmSync(root, { recursive: true, force: true });
});

describe("collectL0InWorker", () => {
  it.skipIf(!workerBuilt)("keeps the loop responsive during a large scan (no tick gap of 500 ms or more)", async () => {
    let lastTick = performance.now();
    let worstGap = 0;
    const ticker = setInterval(() => {
      const now = performance.now();
      worstGap = Math.max(worstGap, now - lastTick);
      lastTick = now;
    }, 20);
    try {
      const collected = await collectL0InWorker(path.join(root, "app"), { workerFile: BUILT_WORKER, timeoutMs: 120_000 });
      const names = collected.result.files.map((f) => f.path);
      expect(names.length).toBeGreaterThan(3000);
      expect(names.some((p) => p.startsWith("node_modules/"))).toBe(false);
      expect(collected.truncated).toBe(false);
      console.log(`[l0-runner] files=${String(names.length)} scanMs=${String(Math.round(collected.result.durationMs))} worstLoopGapMs=${String(Math.round(worstGap))}`);
    } finally {
      clearInterval(ticker);
    }
    expect(worstGap).toBeLessThan(500);
  }, 180_000);

  it.skipIf(!workerBuilt)("rejects when the scan does not finish within the timeout", async () => {
    await expect(collectL0InWorker(path.join(root, "app"), { workerFile: BUILT_WORKER, timeoutMs: 1 })).rejects.toThrow(
      /did not finish within 1 ms/,
    );
  });

  it("rejects when the worker file cannot be loaded (no silent inline fallback)", async () => {
    await expect(
      collectL0InWorker(os.tmpdir(), { workerFile: path.join(os.tmpdir(), "ef-no-such-worker.js"), timeoutMs: 20_000 }),
    ).rejects.toBeInstanceOf(Error);
  });
});
