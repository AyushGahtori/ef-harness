// covers: AREA-STEER — sweep dry-run and git HEAD: a dry-run codemod leaves files untouched and skips a jscodeshift step; the git engine reads HEAD and exports sweep modules
// NOTE: the probe runs inside the real Tier C sandbox. Tier C runs only in a sealed attempt folder that the app checked out
// (the same path the sweep runner uses), so the test seals one, and the engine gets the host isolation selector.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  HarnessRunEngine,
  attemptLayout,
  checkoutAttemptFolder,
  createHostSandboxSelector,
  disposeAttemptFolder,
  releaseAttemptFolderMarks,
} from "@ef-harness/sandbox";
import { afterEach, describe, expect, it } from "vitest";
import { createProductionCodemodBackend } from "../../src/sweeps/codemod-backends.js";
import { DeterministicCodemodRunner } from "../../src/sweeps/deterministic-codemod-runner.js";
import { HarnessRunSandbox } from "../../src/sweeps/harness-run-sandbox.js";
import { readRepositoryHead } from "../../src/sweeps/repository-head.js";
import { investigationModules } from "../../src/index.js";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("sweep dry-run and git HEAD (real sandbox and git)", () => {
  // Only Windows has a sandbox EF can use; without one the codemod is refused.
  it.skipIf(process.platform !== "win32")("leaves files untouched when a sandboxed codemod dry-run is requested", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "ef-sweep-dry-"));
    dirs.push(root);
    const attemptRoot = path.join(root, "attempts");
    const attemptId = "sweep-dry-1";
    const layout = attemptLayout(attemptRoot, attemptId);
    const source = "export function getUser() { return 1; }\n";
    const sealed = await checkoutAttemptFolder({
      attemptRoot,
      attemptId,
      fill: async (worktree) => {
        writeFileSync(path.join(worktree, ".git"), "gitdir: sweep-dry\n", "utf8");
        writeFileSync(path.join(worktree, "module.ts"), source, "utf8");
      },
    });
    const projectRoot = sealed.worktreePath;
    const file = path.join(projectRoot, "module.ts");
    const engine = new HarnessRunEngine({
      artifactRoot: path.join(root, "artifacts"),
      isolation: createHostSandboxSelector(),
    });
    try {
      const runner = new DeterministicCodemodRunner({
        sandbox: new HarnessRunSandbox(engine, "sweep-dry"),
        codemods: createProductionCodemodBackend(),
      });
      const preview = await runner.runStep(projectRoot, {
        engine: "ts-morph",
        scopeGlobs: ["rename:getUser->getAccount", "*.ts"],
        dryRun: true,
      });
      expect(preview.ok).toBe(true);
      if (preview.ok) expect(preview.applied).toBe(false);
      expect(readFileSync(file, "utf8")).toBe(source);
      const calls: string[][] = [];
      const recording = new DeterministicCodemodRunner({
        sandbox: {
          run: async (_cwd, command, args) => {
            calls.push([command, ...args]);
            return { exitCode: 0, stdout: "", stderr: "" };
          },
        },
        codemods: createProductionCodemodBackend(),
      });
      const skipped = await recording.runStep(projectRoot, {
        engine: "jscodeshift",
        scopeGlobs: ["transform.js"],
        dryRun: true,
      });
      expect(skipped).toMatchObject({ ok: true, applied: false });
      expect(calls.some((argv) => argv.includes("transform.js"))).toBe(false);
      expect(readFileSync(file, "utf8")).toBe(source);
    } finally {
      engine.close();
      releaseAttemptFolderMarks(layout);
      disposeAttemptFolder(layout, undefined, { releaseMarks: false });
    }
  });

  it("reads HEAD through the git engine and exports sweep modules", async () => {
    const repo = path.resolve(fileURLToPath(new URL(".", import.meta.url)), "..", "..", "..", "..");
    const head = await readRepositoryHead(repo);
    expect(head).toMatch(/^[0-9a-f]{40}$/);
    expect(investigationModules.sweeps.SweepOrchestrator).toBeTypeOf("function");
    expect(investigationModules["sweep-guards"].PostSweepBriefSymbolUpdater).toBeTypeOf("function");
    expect(investigationModules.pipeline.MysteryBugInvestigationPipeline).toBeTypeOf("function");
    expect(investigationModules.localization.FlakeSafeGitBisector).toBeTypeOf("function");
  });
});
