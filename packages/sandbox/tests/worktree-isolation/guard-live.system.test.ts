// covers: AREA-SANDBOX — writes inside a sealed worktree under the guard, and is refused a write outside it
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  attemptLayout,
  checkoutAttemptFolder,
  disposeAttemptFolder,
  releaseAttemptFolderMarks,
} from "../../src/attempt-folder/index.js";
import { LocalArtifactManager } from "../../src/harness-run/artifacts.js";
import { MemoryDenialLogger } from "../../src/harness-run/denial-log.js";
import { HarnessRunEngine } from "../../src/harness-run/engine.js";
import { InMemoryLocalTracer, TelemetryDb } from "../../src/harness-run/telemetry.js";
import { attemptSiblingPaths } from "../../src/attempt-folder/layout.js";
import { TierCRestrictedTokenProvider } from "../../src/tier-c-d-selector/tier-c-provider.js";
import { WorktreeIsolationSelector } from "../../src/worktree-isolation/selector.js";

/*
 * The low-integrity guard on a real sealed worktree (Windows only). The command runs through the shared warm Tier C broker
 * against an attempt folder sealed with the real ACLs. It must write inside its worktree and be refused outside it.
 * Other hosts skip this suite: the guard does not exist there, and the worktree policy is covered by worktree-isolation.test.ts.
 */
const LIVE = process.platform === "win32";
const SUITE = LIVE
  ? "worktree guard live (Windows low integrity, real sealed attempt folder)"
  : "worktree guard live (skipped: the low-integrity guard is Windows-only)";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots.splice(0)) {
    try {
      fs.rmSync(root, { recursive: true, force: true });
    } catch {
      // A sealed folder can keep a handle for a moment. The OS temp cleaner owns leftovers.
    }
  }
});

describe.skipIf(!LIVE)(SUITE, () => {
  it("writes inside a sealed worktree under the guard, and is refused a write outside it", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "efh guard live "));
    roots.push(root);
    const attemptRoot = path.join(root, "attempts");
    const attemptId = "guard-live-1";
    const layout = attemptLayout(attemptRoot, attemptId);
    const sealed = await checkoutAttemptFolder({
      attemptRoot,
      attemptId,
      // A pointer file is enough for the ACL path. Git itself is covered by the parallel-worktrees planner suite.
      fill: async (worktree) => {
        fs.writeFileSync(path.join(worktree, ".git"), "gitdir: nowhere\n");
      },
    });
    expect(sealed.aclEnforced).toBe(true);
    fs.mkdirSync(path.join(sealed.worktreePath, "node_modules"), { recursive: true });

    const outside = path.join(root, "outside-the-worktree.txt");
    const probe = path.join(sealed.worktreePath, "probe.js");
    fs.writeFileSync(
      probe,
      [
        "const fs = require('node:fs');",
        "const outcome = {};",
        "try { fs.writeFileSync('inside.txt', 'ok'); outcome.inside = 'written'; } catch (e) { outcome.inside = e.code; }",
        `try { fs.writeFileSync(${JSON.stringify(outside)}, 'escaped'); outcome.outside = 'written'; } catch (e) { outcome.outside = e.code; }`,
        "fs.writeFileSync('outcome.json', JSON.stringify(outcome));",
        "",
      ].join("\n"),
    );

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
        attemptId,
        worktreePath: sealed.worktreePath,
        attemptTempDir: attemptSiblingPaths(sealed.worktreePath).tempPath,
        command: [process.execPath, probe],
        timeoutMs: 60_000,
      });

      expect(result.tier).toBe("worktree");
      expect(result.guard).toBe("C");
      expect(result.exitCode).toBe(0);
      const outcome = JSON.parse(fs.readFileSync(path.join(sealed.worktreePath, "outcome.json"), "utf8")) as {
        inside: string;
        outside: string;
      };
      expect(outcome.inside).toBe("written");
      expect(outcome.outside).not.toBe("written");
      expect(fs.existsSync(outside)).toBe(false);
    } finally {
      engine.close();
      telemetry.close();
      releaseAttemptFolderMarks(layout);
      disposeAttemptFolder(layout, undefined, { releaseMarks: false });
    }
  });
});
