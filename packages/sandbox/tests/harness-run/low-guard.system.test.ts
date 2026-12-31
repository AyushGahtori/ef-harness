// covers: AREA-SANDBOX — the Windows low guard runs a piped child process and still refuses a write outside the worktree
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
import { TierCRestrictedTokenProvider } from "../../src/tier-c-d-selector/tier-c-provider.js";
import { WorktreeIsolationSelector } from "../../src/worktree-isolation/selector.js";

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

describe.skipIf(process.platform !== "win32")("the low guard", () => {
  it("runs a piped child, which cannot write outside, into node_modules, or over .git", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "efh low guard "));
    roots.push(root);
    const layout = attemptLayout(path.join(root, "attempts"), "low-guard-1");
    const outside = path.join(root, "outside.txt");
    const child = [
      "const fs = require('node:fs');",
      `for (const target of [${JSON.stringify(outside)}, 'node_modules/planted.js', '.git']) {`,
      "  try { fs.writeFileSync(target, 'x'); console.log('WROTE ' + target); } catch (error) { console.log('REFUSED ' + error.code); }",
      "}",
    ].join("\n");
    const sealed = await checkoutAttemptFolder({
      attemptRoot: layout.root,
      attemptId: layout.attemptId,
      fill: async (tree) => {
        fs.writeFileSync(path.join(tree, ".git"), "gitdir: nowhere\n");
        fs.mkdirSync(path.join(tree, "node_modules"));
        fs.writeFileSync(path.join(tree, "child.js"), child);
        // Under the strict guard the piped start fails with EPERM, which sends the command to the low guard.
        fs.writeFileSync(
          path.join(tree, "piped.js"),
          "const r = require('node:child_process').spawnSync(process.execPath, ['child.js'], { encoding: 'utf8' });\nif (r.error) throw r.error;\nprocess.stdout.write(r.stdout);\n",
        );
      },
    });
    const artifacts = new LocalArtifactManager(path.join(root, "artifacts"));
    const engine = new HarnessRunEngine({
      artifacts,
      tracer: new InMemoryLocalTracer(),
      denialLog: new MemoryDenialLogger(),
      telemetry: new TelemetryDb(path.join(root, "telemetry.db")),
      isolation: new WorktreeIsolationSelector({ guard: new TierCRestrictedTokenProvider() }),
    });
    try {
      const result = await engine.executeSandboxedCommand({
        attemptId: layout.attemptId,
        worktreePath: sealed.worktreePath,
        command: ["node", "piped.js"],
        timeoutMs: 90_000,
      });
      const output = (await artifacts.readRaw(result.artifactId)).toString("utf8");
      expect(result.exitCode, output).toBe(0);
      expect(result.guard).toBe("low");
      expect(result.unguarded).toBeUndefined();
      expect(output.match(/REFUSED/g), output).toHaveLength(3);
      expect(output).not.toContain("WROTE");
      expect(fs.existsSync(outside)).toBe(false);
    } finally {
      engine.close();
      releaseAttemptFolderMarks(layout);
      disposeAttemptFolder(layout, undefined, { releaseMarks: false });
    }
  }, 240_000);
});
