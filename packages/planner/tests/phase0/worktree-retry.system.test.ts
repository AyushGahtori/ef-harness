// covers: AREA-PLAN — a setup folder git refuses once is tried again, and a lasting refusal says why
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { GitIntegrationRepo } from "../../src/phase0/git-repo.js";

it("adds the folder once a lock has gone, and names the reason when it stays", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "ef-p0-wt-"));
  try {
    const repo = await GitIntegrationRepo.init(path.join(root, "repo"));
    // The lock another git process holds on the branch being made.
    const lock = path.join(root, "repo", ".git", "refs", "heads", "harness", "t", "P0.6", "1.lock");
    mkdirSync(path.dirname(lock), { recursive: true });
    writeFileSync(lock, "");
    setTimeout(() => rmSync(lock, { force: true }), 300);
    await repo.addWorktree("harness/t/P0.6/1", path.join(root, "slots", "a"));
    writeFileSync(path.join(root, "repo", ".git", "refs", "heads", "harness", "t", "stuck.lock"), "");
    await expect(repo.addWorktree("harness/t/stuck", path.join(root, "slots", "b"))).rejects.toThrow(/lock|cannot|unable/i);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);
