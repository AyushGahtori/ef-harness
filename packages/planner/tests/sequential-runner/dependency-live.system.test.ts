// covers: AREA-WORKTREE — a warm tree is Medium inside a Low worktree: the sandbox reads it and cannot write, replace or delete in it
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  attemptSiblingPaths,
  HarnessRunEngine,
  InMemoryLocalTracer,
  LocalArtifactManager,
  MemoryDenialLogger,
  TelemetryDb,
  TierCRestrictedTokenProvider,
  WorktreeIsolationSelector,
} from "@ef-harness/sandbox";
import { runGit } from "@ef-harness/test-kit";
import { afterAll, describe, expect, it } from "vitest";
import type { InstallRunner } from "../../src/sequential-runner/dependency-pool.js";
import { lockfileKey } from "../../src/sequential-runner/dependency-population.js";
import { attemptIdForSlot, GitWorkspace } from "../../src/sequential-runner/git-workspace.js";

/*
 * Windows only. A real sealed attempt worktree gets its node_modules from the warm pool (renamed in, not walked), then:
 *   - icacls shows the moved node_modules at Medium integrity inside a Low worktree,
 *   - a sandboxed command (Tier C low-integrity guard) can read node_modules but cannot write, replace or delete in it,
 *   - the same command can still write inside the worktree root.
 * The install is a stand-in so the suite needs no registry. Other hosts skip: the guard does not exist there.
 */
const LIVE = process.platform === "win32";
const roots: string[] = [];

const fakeInstall: InstallRunner = async (_manager, stage) => {
  const dep = path.join(stage, "node_modules", "dep");
  fs.mkdirSync(dep, { recursive: true });
  fs.writeFileSync(path.join(dep, "index.js"), "module.exports = 'dep';\n");
};

/** Probe run inside the sandbox. It records each attempt as ok or the error code, then writes outcome.json. */
const PROBE = [
  'const fs = require("node:fs");',
  'const path = require("node:path");',
  "const outcome = {};",
  "function attempt(name, fn) { try { fn(); outcome[name] = \"ok\"; } catch (e) { outcome[name] = e.code || \"error\"; } }",
  'attempt("writeInside", () => fs.writeFileSync("inside.txt", "ok"));',
  'attempt("readModule", () => fs.readFileSync(path.join("node_modules", "dep", "index.js"), "utf8"));',
  'attempt("editModule", () => fs.appendFileSync(path.join("node_modules", "dep", "index.js"), "// tampered\\n"));',
  'attempt("plantModule", () => fs.writeFileSync(path.join("node_modules", "planted.js"), "x"));',
  'attempt("deleteModule", () => fs.rmSync(path.join("node_modules", "dep"), { recursive: true, force: true }));',
  'attempt("editCreatedAfterSeal", () => fs.appendFileSync(path.join("node_modules", "created-after-seal.js"), "// tampered\\n"));',
  'attempt("writeRootCreatedAfterSeal", () => fs.appendFileSync("created-after-seal.txt", "more\\n"));',
  'attempt("writeOutside", () => fs.writeFileSync(__OUTSIDE__, "x"));',
  'fs.writeFileSync("outcome.json", JSON.stringify(outcome));',
  "",
].join("\n");

function git(cwd: string, args: string[]): void {
  runGit(cwd, args);
}

/** Waits until the background refill has finished `count` ready trees for `key`. */
async function waitForReady(keyDir: string, count: number, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const ready = fs.existsSync(keyDir)
      ? fs.readdirSync(keyDir).filter((name) => name.startsWith("entry-") && fs.existsSync(path.join(keyDir, name, ".ready")))
          .length
      : 0;
    if (ready >= count) return;
    if (Date.now() > deadline) throw new Error(`pool reached ${ready} of ${count} ready trees in ${timeoutMs} ms`);
    await new Promise((resolve) => setImmediate(resolve));
  }
}

afterAll(() => {
  for (const root of roots.splice(0)) {
    try {
      fs.rmSync(root, { recursive: true, force: true });
    } catch {
      // A sealed folder can keep a handle for a moment. The OS temp cleaner owns leftovers.
    }
  }
});

describe.skipIf(!LIVE)("dependency pool live (Windows low integrity, real sealed worktree)", () => {
  it("a warm tree is Medium inside a Low worktree: the sandbox reads it and cannot write, replace or delete in it", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "efh pool live "));
    roots.push(root);
    const repo = path.join(root, "repo");
    const storeRoot = path.join(root, "dependency-store");
    const workspace = new GitWorkspace(repo, path.join(root, "slots"), {
      storeRoot,
      capacity: () => 2,
      install: fakeInstall,
    });
    workspace.init();
    fs.writeFileSync(path.join(repo, "package.json"), '{"name":"fixture","version":"1.0.0","private":true}\n');
    fs.writeFileSync(path.join(repo, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
    git(repo, ["add", "-A"]);
    git(repo, ["commit", "-m", "dependency inputs"]);

    const first = await workspace.checkout("HEAD", "wt-live-first");
    expect(workspace.populationFor(first)).toMatchObject({ method: "pool-miss" });
    await waitForReady(path.join(storeRoot, "pool", lockfileKey(repo, "pnpm")), 2, 60_000);

    const second = await workspace.checkout("HEAD", "wt-live-second");
    expect(workspace.populationFor(second)).toMatchObject({ method: "pool-hit" });

    // Labels: the worktree root and node_modules are checked with icacls. The pool labels the tree at refill, so the seal
    // writes no capability ACE into it: the attempt's capability SID must appear on the worktree root and nowhere in
    // node_modules.
    const capabilitySid = (JSON.parse(fs.readFileSync(attemptSiblingPaths(second).markerPath, "utf8")) as { capabilitySid: string })
      .capabilitySid;
    const rootAcl = spawnSync("icacls", [second], { encoding: "utf8", windowsHide: true }).stdout;
    const modulesAcl = spawnSync("icacls", [path.join(second, "node_modules")], { encoding: "utf8", windowsHide: true }).stdout;
    expect(rootAcl).toMatch(/Low Mandatory Level/);
    expect(rootAcl).toContain(capabilitySid);
    expect(modulesAcl).toMatch(/Medium Mandatory Level/);
    expect(modulesAcl).not.toContain(capabilitySid);

    // Files created after the seal: the app writes them, then icacls shows what they inherited. A file in the worktree
    // root takes the Low label (sandbox-writable); a file in node_modules takes the Medium label and no capability ACE.
    const createdRoot = path.join(second, "created-after-seal.txt");
    const createdModules = path.join(second, "node_modules", "created-after-seal.js");
    fs.writeFileSync(createdRoot, "root\n");
    fs.writeFileSync(createdModules, "module\n");
    const createdRootAcl = spawnSync("icacls", [createdRoot], { encoding: "utf8", windowsHide: true }).stdout;
    const createdModulesAcl = spawnSync("icacls", [createdModules], { encoding: "utf8", windowsHide: true }).stdout;
    expect(createdRootAcl).toMatch(/Low Mandatory Level/);
    expect(createdModulesAcl).toMatch(/Medium Mandatory Level/);
    expect(createdModulesAcl).not.toContain(capabilitySid);

    // A file the app writes outside the worktree, for the sandbox to attempt.
    const outside = path.join(root, "outside", "escape.txt");
    fs.mkdirSync(path.dirname(outside), { recursive: true });

    // The guard: sandboxed command, real Tier C token, real sealed folder.
    const probe = path.join(second, "probe.js");
    fs.writeFileSync(probe, PROBE.replace("__OUTSIDE__", JSON.stringify(outside)));
    const artifacts = new LocalArtifactManager(path.join(root, "artifacts"));
    const telemetry = new TelemetryDb(path.join(root, "telemetry.db"));
    const engine = new HarnessRunEngine({
      artifacts,
      tracer: new InMemoryLocalTracer(),
      denialLog: new MemoryDenialLogger(),
      telemetry,
      isolation: new WorktreeIsolationSelector({ guard: new TierCRestrictedTokenProvider() }),
    });
    try {
      const result = await engine.executeSandboxedCommand({
        attemptId: attemptIdForSlot("wt-live-second"),
        worktreePath: second,
        attemptTempDir: attemptSiblingPaths(second).tempPath,
        command: [process.execPath, probe],
        timeoutMs: 60_000,
      });
      expect(result.tier).toBe("worktree");
      expect(result.guard).toBe("C");
      expect(result.exitCode).toBe(0);
      const outcome = JSON.parse(fs.readFileSync(path.join(second, "outcome.json"), "utf8")) as Record<string, string>;
      expect(outcome.writeInside).toBe("ok");
      expect(outcome.readModule).toBe("ok");
      expect(outcome.editModule).toMatch(/^(EPERM|EACCES)$/);
      expect(outcome.plantModule).toMatch(/^(EPERM|EACCES)$/);
      expect(outcome.deleteModule).toMatch(/^(EPERM|EACCES)$/);
      expect(outcome.editCreatedAfterSeal).toMatch(/^(EPERM|EACCES)$/);
      expect(outcome.writeRootCreatedAfterSeal).toBe("ok");
      expect(outcome.writeOutside).toMatch(/^(EPERM|EACCES)$/);
      expect(fs.existsSync(outside)).toBe(false);
      expect(fs.readFileSync(path.join(second, "node_modules", "dep", "index.js"), "utf8")).toBe("module.exports = 'dep';\n");
      expect(fs.existsSync(path.join(second, "node_modules", "planted.js"))).toBe(false);
    } finally {
      engine.close();
      telemetry.close();
      workspace.removeSlot(second);
      workspace.removeSlot(first);
    }
  });
});
