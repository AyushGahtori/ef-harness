// covers: AREA-SANDBOX — a sealed folder is guarded without being asked for, and ordinary work still runs there
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  attemptLayout,
  checkoutAttemptFolder,
  disposeAttemptFolder,
  releaseAttemptFolderMarks,
  type AttemptLayout,
} from "../../src/attempt-folder/index.js";
import { LocalArtifactManager } from "../../src/harness-run/artifacts.js";
import { MemoryDenialLogger } from "../../src/harness-run/denial-log.js";
import { HarnessRunEngine } from "../../src/harness-run/engine.js";
import { guardBlockReason } from "../../src/harness-run/package-manager.js";
import { InMemoryLocalTracer, TelemetryDb } from "../../src/harness-run/telemetry.js";
import { TierCRestrictedTokenProvider } from "../../src/tier-c-d-selector/tier-c-provider.js";
import { WorktreeIsolationSelector } from "../../src/worktree-isolation/selector.js";

const REPO = path.resolve(__dirname, "../../../..");
const LINKED = ["typescript", "vitest", "vite"] as const;

describe("what counts as stopped by the guard", () => {
  it("tells a blocked program or folder from a fault in the code", () => {
    for (const blocked of [
      "Error: EPERM: operation not permitted, mkdir 'C:\\a\\node_modules\\.vite-temp'",
      "  Error: spawn EPERM",
      "'git' is not recognized as an internal or external command,",
      "spawnSync git ENOENT",
    ]) {
      expect(guardBlockReason(`one\n${blocked}\ntwo`), blocked).not.toBeNull();
    }
    for (const fault of [
      "AssertionError: expected 1 to be 2",
      "'vitset' is not recognized as an internal or external command,",
      "Error: ENOENT: no such file or directory, open 'node_modules/x/y.json'",
      "Error: EPERM: operation not permitted, open 'C:\\Windows\\x'",
    ]) {
      expect(guardBlockReason(fault), fault).toBeNull();
    }
  });
});

describe.skipIf(process.platform !== "win32")("a sealed folder under the guard, with no temp folder named", () => {
  let root = "";
  let outside = "";
  let worktree = "";
  let layout: AttemptLayout;
  let engine: HarnessRunEngine;
  let artifacts: LocalArtifactManager;
  /** As a build the person started runs it: with their yes to run without the guard what the guard blocks. */
  let consented: HarnessRunEngine;

  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "efh guard default "));
    outside = path.join(root, "outside.txt");
    layout = attemptLayout(path.join(root, "attempts"), "guard-default-1");
    const sealed = await checkoutAttemptFolder({
      attemptRoot: layout.root,
      attemptId: layout.attemptId,
      fill: async (tree) => {
        const put = (file: string, body: string): void => {
          fs.mkdirSync(path.dirname(path.join(tree, file)), { recursive: true });
          fs.writeFileSync(path.join(tree, file), body);
        };
        put(".git", "gitdir: nowhere\n");
        put("package.json", JSON.stringify({ name: "p", private: true, type: "module", scripts: { test: "node --test", typecheck: "tsc --noEmit", unit: "vitest run spec/u.spec.ts", red: "node red.js", build: "vite build" } }));
        put("escape.js", `import fs from "node:fs";\ntry { fs.writeFileSync(${JSON.stringify(outside)}, "x"); console.log("ESCAPED"); } catch (error) { console.log("REFUSED " + error.code); }\nfs.writeFileSync("inside.txt", "ok");\n`);
        put("one.test.js", "import { test } from 'node:test';\ntest('one', () => {});\n");
        put("two.test.js", "import { test } from 'node:test';\ntest('two', () => {});\n");
        put("tsconfig.json", JSON.stringify({ compilerOptions: { strict: true, noEmit: true, types: [] }, include: ["src"] }));
        put("src/m.ts", "export const n: number = 1;\n");
        put("spec/u.spec.ts", "import { expect, it } from 'vitest';\nimport { n } from '../src/m';\nit('n', () => expect(typeof n).toBeDefined());\n");
        put("red.js", "import fs from 'node:fs';\nfs.appendFileSync('runs.txt', 'x');\nthrow new Error('AssertionError: expected 1 to be 2');\n");
        put("index.html", "<!doctype html><script type=module src=/main.js></script>");
        put("main.js", "console.log('hi');\n");
        put("vite.config.js", "export default {};\n");
      },
    });
    worktree = sealed.worktreePath;
    // The repository's own tools, as installed packages of the project.
    const modules = path.join(worktree, "node_modules");
    fs.mkdirSync(path.join(modules, ".bin"), { recursive: true });
    const vitest = fs.realpathSync(path.join(REPO, "node_modules", "vitest"));
    const from = { typescript: fs.realpathSync(path.join(REPO, "node_modules", "typescript")), vitest, vite: fs.realpathSync(path.join(vitest, "..", "vite")) };
    for (const name of LINKED) fs.symlinkSync(from[name], path.join(modules, name), "junction");
    for (const [tool, script] of [["tsc", "typescript\\bin\\tsc"], ["vitest", "vitest\\vitest.mjs"], ["vite", "vite\\bin\\vite.js"]]) {
      fs.writeFileSync(path.join(modules, ".bin", `${tool!}.cmd`), `@node "%~dp0..\\${script!}" %*\r\n`);
    }
    artifacts = new LocalArtifactManager(path.join(root, "artifacts"));
    engine = new HarnessRunEngine({
      artifacts,
      tracer: new InMemoryLocalTracer(),
      denialLog: new MemoryDenialLogger(),
      telemetry: new TelemetryDb(path.join(root, "telemetry.db")),
      isolation: new WorktreeIsolationSelector({ guard: new TierCRestrictedTokenProvider() }),
    });
    consented = new HarnessRunEngine({
      artifacts,
      tracer: new InMemoryLocalTracer(),
      denialLog: new MemoryDenialLogger(),
      telemetry: new TelemetryDb(path.join(root, "telemetry-2.db")),
      isolation: new WorktreeIsolationSelector({ guard: new TierCRestrictedTokenProvider() }),
      unguardedFallback: true,
    });
  }, 120_000);

  afterAll(() => {
    consented?.close();
    engine?.close();
    if (!root) return;
    for (const name of LINKED) {
      try {
        fs.rmdirSync(path.join(worktree, "node_modules", name));
      } catch {
        // Never linked: the setup failed first.
      }
    }
    try {
      releaseAttemptFolderMarks(layout);
      disposeAttemptFolder(layout, undefined, { releaseMarks: false });
      fs.rmSync(root, { recursive: true, force: true });
    } catch {
      // A sealed folder can keep a handle for a moment. The OS temp cleaner owns leftovers.
    }
  });

  const run = async (command: readonly string[], attemptTempDir?: string, by = engine) => {
    const result = await by.executeSandboxedCommand({
      attemptId: layout.attemptId,
      worktreePath: worktree,
      command,
      timeoutMs: 90_000,
      ...(attemptTempDir === undefined ? {} : { attemptTempDir }),
    });
    return { ...result, output: (await artifacts.readRaw(result.artifactId)).toString("utf8") };
  };

  it("cannot write outside, whether the temp folder is left out or another one is named", async () => {
    for (const temp of [undefined, root, worktree]) {
      const result = await run(["node", "escape.js"], temp);
      expect(result.guard).toBe("C");
      expect(result.output).toContain("REFUSED EPERM");
      expect(result.exitCode, result.output).toBe(0);
      expect(fs.existsSync(outside)).toBe(false);
    }
    expect(fs.readFileSync(path.join(worktree, "inside.txt"), "utf8")).toBe("ok");
  }, 120_000);

  it("still runs a node:test suite and a type check", async () => {
    const tests = await run(["npm", "test"]);
    expect(tests.exitCode, tests.output).toBe(0);
    expect(tests.output).toMatch(/pass 2/);
    const types = await run(["npm", "run", "typecheck"]);
    expect(types.exitCode, types.output).toBe(0);
    fs.writeFileSync(path.join(worktree, "src", "m.ts"), "export const n: number = 'no';\n");
    const wrong = await run(["npm", "run", "typecheck"]);
    expect(wrong.output).toContain("error TS2322");
    expect(wrong.guardBlock).toBeUndefined();
  }, 240_000);

  // Git is not on the guard's PATH. Whether the tests and the build pass in the low guard depends on their writing into
  // node_modules, which stays read-only there.
  it("tries the low guard, and says so when that stops the command too", async () => {
    for (const command of [["npm", "run", "unit"], ["npm", "run", "build"], ["git", "status"]]) {
      const result = await run(command);
      expect(result.guard).toBe("low");
      expect(result.unguarded).toBeUndefined();
      if (result.exitCode !== 0 || command[0] === "git") expect(result.guardBlock, result.output).toBeDefined();
    }
  }, 240_000);

  it("with their yes, gets a vitest run and a vite build through, in the low guard or outside it", async () => {
    for (const command of [["npm", "run", "unit"], ["npm", "run", "build"]]) {
      // The second time goes straight there: the output holds no failed first try.
      for (let time = 1; time <= 2; time += 1) {
        const result = await run(command, undefined, consented);
        expect(result.exitCode, result.output).toBe(0);
        expect(result.guard).toBe(result.unguarded === undefined ? "low" : "none");
        expect(result.output).toContain(result.unguarded === undefined ? "compatibility mode" : "EF: ran outside the sandbox");
        expect(result.guardBlock).toBeUndefined();
      }
    }
    const after = await run(["node", "escape.js"], undefined, consented);
    expect(after.guard).toBe("C");
    expect(after.output).toContain("REFUSED EPERM");
    expect(fs.existsSync(outside)).toBe(false);
  }, 240_000);

  it("never runs a failing test a second time", async () => {
    const result = await run(["npm", "run", "red"], undefined, consented);
    expect(result.exitCode).not.toBe(0);
    expect(result.guard).toBe("C");
    expect(result.unguarded).toBeUndefined();
    expect(fs.readFileSync(path.join(worktree, "runs.txt"), "utf8")).toBe("x");
  }, 120_000);
});
