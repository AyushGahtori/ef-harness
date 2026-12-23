// covers: AREA-SANDBOX — a package.json script with pre/post steps, quotes, a variable and a pipe runs under the guard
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
import { attemptSiblingPaths } from "../../src/attempt-folder/layout.js";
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

describe.skipIf(process.platform !== "win32")("package.json scripts under the Windows guard", () => {
  it("runs pre and post steps, quotes, a variable, a pipe and an installed tool, still unable to write outside", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "efh guard scripts "));
    roots.push(root);
    const attemptRoot = path.join(root, "attempts");
    const attemptId = "guard-scripts-1";
    const layout = attemptLayout(attemptRoot, attemptId);
    const outside = path.join(root, "outside.txt");
    const manifest = {
      name: "p",
      private: true,
      version: "1.0.0",
      scripts: {
        prebuild: "node say.js PRE",
        build: 'node say.js "two words" %EF_HARNESS_ATTEMPT_ID% | node upper.js && mytool',
        postbuild: "node say.js POST && node escape.js && npm run nested",
        nested: "node say.js NESTED",
        "calls-pnpm": "pnpm run nested",
      },
    };
    const sealed = await checkoutAttemptFolder({
      attemptRoot,
      attemptId,
      fill: async (worktree) => {
        const put = (file: string, body: string): void => {
          fs.mkdirSync(path.dirname(path.join(worktree, file)), { recursive: true });
          fs.writeFileSync(path.join(worktree, file), body);
        };
        put(".git", "gitdir: nowhere\n");
        put("package.json", JSON.stringify(manifest));
        put("say.js", "console.log('SAY ' + JSON.stringify(process.argv.slice(2)));\n");
        put("upper.js", "let t='';process.stdin.on('data',d=>t+=d).on('end',()=>console.log('PIPED '+t.trim().toUpperCase()));\n");
        put("escape.js", `try { require('node:fs').writeFileSync(${JSON.stringify(outside)}, 'x'); console.log('ESCAPED'); } catch (e) { console.log('REFUSED ' + e.code); }\n`);
        put("node_modules/.bin/mytool.cmd", "@echo TOOL RAN\r\n");
        // A file of the project's own with a manager's name is never started in its place.
        put("npm.cmd", "@echo FAKE MANAGER\r\n");
        put("pnpm.cmd", "@echo FAKE MANAGER\r\n");
      },
    });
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
      for (const manager of ["npm", "pnpm"]) {
        const result = await engine.executeSandboxedCommand({
          attemptId,
          worktreePath: sealed.worktreePath,
          attemptTempDir: attemptSiblingPaths(sealed.worktreePath).tempPath,
          command: [manager, "run", "build"],
          timeoutMs: 90_000,
        });
        const output = (await artifacts.readRaw(result.artifactId)).toString("utf8");
        expect(result.guard).toBe("C");
        expect(output).toContain('SAY ["PRE"]');
        expect(output).toContain(`PIPED SAY ["TWO WORDS","${attemptId.toUpperCase()}"]`);
        expect(output).toContain("TOOL RAN");
        expect(output).toContain('SAY ["POST"]');
        expect(output).toContain('SAY ["NESTED"]');
        expect(output).toContain("REFUSED EPERM");
        expect(output).not.toContain("FAKE MANAGER");
        expect(result.exitCode, output).toBe(0);
        expect(fs.existsSync(outside)).toBe(false);
      }
      // pnpm is not on the guard's PATH, and the project's own pnpm.cmd does not stand in for it.
      const inner = await engine.executeSandboxedCommand({
        attemptId,
        worktreePath: sealed.worktreePath,
        attemptTempDir: attemptSiblingPaths(sealed.worktreePath).tempPath,
        command: ["pnpm", "run", "calls-pnpm"],
        timeoutMs: 90_000,
      });
      const said = (await artifacts.readRaw(inner.artifactId)).toString("utf8");
      expect(inner.exitCode, said).not.toBe(0);
      expect(said).toContain("EF: pnpm cannot be called from inside another command");
      expect(said).not.toContain("FAKE MANAGER");
    } finally {
      engine.close();
      telemetry.close();
      releaseAttemptFolderMarks(layout);
      disposeAttemptFolder(layout, undefined, { releaseMarks: false });
    }
  }, 240_000);
});
