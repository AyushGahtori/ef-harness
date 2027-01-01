// covers: AREA-SANDBOX — the Windows low guard runs a piped child process and still refuses a write outside the worktree
import { spawn } from "node:child_process";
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

// The guard's PATH does not hold it.
const POWERSHELL = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");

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

  it("cannot write or delete in another attempt, made before or after, and cannot end EF's own processes", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "efh low guard two "));
    roots.push(root);
    const attempts = path.join(root, "attempts");
    const first = attemptLayout(attempts, "attempt-1");
    const second = attemptLayout(attempts, "attempt-2");
    // Another program of the person: the control, which shows that the question below is asked rightly.
    const bystander = spawn(process.execPath, ["-e", "setTimeout(() => {}, 200_000)"], { stdio: "ignore", windowsHide: true });
    const script = (other: string): string =>
      [
        "const fs = require('node:fs');",
        "const { spawnSync } = require('node:child_process');",
        // The strict guard, which is tried first, stops here with EPERM: what follows is asked of the low guard only.
        "const first = spawnSync(process.execPath, ['-v'], { encoding: 'utf8' });",
        "if (first.error) throw first.error;",
        "const attempt = (name, act) => { try { act(); console.log('DID ' + name); } catch (error) { console.log('REFUSED ' + name + ' ' + error.code); } };",
        "attempt('own', () => { fs.writeFileSync('own.txt', 'x'); fs.renameSync('own.txt', 'own2.txt'); fs.unlinkSync('own2.txt'); });",
        `attempt('write', () => fs.writeFileSync(${JSON.stringify(path.join(other, "planted.txt"))}, 'x'));`,
        `attempt('change', () => fs.appendFileSync(${JSON.stringify(path.join(other, "src", "kept.txt"))}, 'x'));`,
        `attempt('delete', () => fs.unlinkSync(${JSON.stringify(path.join(other, "src", "kept.txt"))}));`,
        `attempt('temp', () => fs.writeFileSync(${JSON.stringify(path.join(`${other}`, "..", `${path.basename(other)}.tmp-probe`))}, 'x'));`,
        "const ask = \"Add-Type -Namespace W -Name K -MemberDefinition '[DllImport(\\\"kernel32.dll\\\")] public static extern System.IntPtr OpenProcess(uint a, bool b, int c);';\"",
        `  + "foreach ($p in ${String(process.pid)}, ${String(bystander.pid)}) { 'END ' + $p + ' ' + ([W.K]::OpenProcess(1, $false, $p) -ne 0) }";`,
        `const r = spawnSync(${JSON.stringify(POWERSHELL)}, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(ask, 'utf16le').toString('base64')], { encoding: 'utf8' });`,
        "if (r.error) throw r.error;",
        "console.log(r.stdout + r.stderr);",
      ].join("\n");
    const fill = (other: string) => async (tree: string) => {
      fs.writeFileSync(path.join(tree, ".git"), "gitdir: nowhere\n");
      fs.mkdirSync(path.join(tree, "node_modules"));
      fs.mkdirSync(path.join(tree, "src"));
      fs.writeFileSync(path.join(tree, "src", "kept.txt"), "kept");
      fs.writeFileSync(path.join(tree, "reach.js"), script(other));
    };
    await checkoutAttemptFolder({ attemptRoot: attempts, attemptId: first.attemptId, fill: fill(second.worktreePath) });
    await checkoutAttemptFolder({ attemptRoot: attempts, attemptId: second.attemptId, fill: fill(first.worktreePath) });
    const artifacts = new LocalArtifactManager(path.join(root, "artifacts"));
    const engine = new HarnessRunEngine({
      artifacts,
      tracer: new InMemoryLocalTracer(),
      denialLog: new MemoryDenialLogger(),
      telemetry: new TelemetryDb(path.join(root, "telemetry.db")),
      isolation: new WorktreeIsolationSelector({ guard: new TierCRestrictedTokenProvider() }),
    });
    try {
      for (const layout of [first, second]) {
        const result = await engine.executeSandboxedCommand({
          attemptId: layout.attemptId,
          worktreePath: layout.worktreePath,
          command: ["node", "reach.js"],
          timeoutMs: 90_000,
        });
        const output = (await artifacts.readRaw(result.artifactId)).toString("utf8");
        expect(result.exitCode, output).toBe(0);
        expect(result.guard, output).toBe("low");
        expect(output).toContain("DID own");
        for (const name of ["write", "change", "temp"]) expect(output).toContain(`REFUSED ${name} EPERM`);
        // The code differs by Windows version here. That the file is still there and whole is checked below.
        expect(output).toContain("REFUSED delete ");
        expect(output).toContain(`END ${String(process.pid)} False`);
        expect(output).toContain(`END ${String(bystander.pid)} True`);
      }
      for (const layout of [first, second]) expect(fs.readFileSync(path.join(layout.worktreePath, "src", "kept.txt"), "utf8")).toBe("kept");
    } finally {
      bystander.kill();
      engine.close();
      for (const layout of [first, second]) {
        releaseAttemptFolderMarks(layout);
        disposeAttemptFolder(layout, undefined, { releaseMarks: false });
      }
    }
  }, 240_000);
});
