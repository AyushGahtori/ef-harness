import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { TierCRestrictedTokenProvider, WorktreeIsolationSelector, checkoutAttemptFolder } from "@ef-harness/sandbox";
import { CombinedRegressionGate } from "../../src/merge-queue/gate.js";
import { gitOk, revParse } from "../../src/merge-queue/git.js";
import { write } from "./support.js";

it("runs installed tools under the Windows guard, where no package manager is on the PATH", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "ef-pm-probe-"));
  const sealed = await checkoutAttemptFolder({
    attemptRoot: path.join(root, "attempts"),
    attemptId: "merge-probe1",
    fill: async (repo) => {
      mkdirSync(repo, { recursive: true });
      write(repo, "package.json", '{ "name": "p", "private": true, "scripts": { "build": "tsc -b && vite build" } }\n');
      write(repo, "node_modules/vite/package.json", '{ "name": "vite", "bin": { "vite": "bin/vite.js" } }\n');
      write(repo, "node_modules/vite/bin/vite.js", "console.log('VITE RAN ' + process.argv.slice(2));\n");
      write(repo, "node_modules/.bin/vite.cmd", '@node "%~dp0\\..\\vite\\bin\\vite.js" %*\r\n');
      write(repo, "node_modules/typescript/package.json", '{ "bin": { "tsc": "./bin/tsc" } }\n');
      write(repo, "node_modules/typescript/bin/tsc", "console.log('TSC RAN');\n");
      write(repo, ".gitignore", "node_modules\n");
      gitOk(repo, ["init", "--initial-branch=main"]);
      gitOk(repo, ["add", "-A"]);
      gitOk(repo, ["commit", "-m", "b"]);
    },
  });
  const repo = sealed.worktreePath;
  const sha = revParse(repo, "HEAD");
  const gate = new CombinedRegressionGate({ evidenceRoot: path.join(root, "e"), isolation: new WorktreeIsolationSelector({ guard: new TierCRestrictedTokenProvider() }) });
  try {
    const r = await gate.run({ repo, worktree: repo, baseSha: sha, headSha: sha });
    const build = r.steps.find((s) => s.step === "build");
    expect(build?.trace).toContain("TSC RAN");
    expect(build?.trace).toContain("VITE RAN build");
    expect(build?.ok).toBe(true);
  } finally {
    gate.close();
    try { rmSync(root, { recursive: true, force: true }); } catch {
      // Best-effort cleanup: a folder a child process still holds is left for the OS to clear.
    }
  }
}, 180_000);

it("runs a build with pre and post steps, quotes and a pipe under the guard, through npm's own script", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "ef-pm-shell-"));
  const scripts = { prebuild: "node say.js PRE", build: 'node say.js "two words" | node upper.js', postbuild: "node say.js POST" };
  const sealed = await checkoutAttemptFolder({
    attemptRoot: path.join(root, "attempts"),
    attemptId: "merge-probe2",
    fill: async (repo) => {
      mkdirSync(repo, { recursive: true });
      write(repo, "package.json", `${JSON.stringify({ name: "p", private: true, version: "1.0.0", packageManager: "npm@11.0.0", scripts })}\n`);
      write(repo, "say.js", "console.log('SAY ' + process.argv.slice(2));\n");
      write(repo, "upper.js", "process.stdin.on('data', (d) => console.log('PIPED ' + String(d).trim().toUpperCase()));\n");
      gitOk(repo, ["init", "--initial-branch=main"]);
      gitOk(repo, ["add", "-A"]);
      gitOk(repo, ["commit", "-m", "b"]);
    },
  });
  const repo = sealed.worktreePath;
  const sha = revParse(repo, "HEAD");
  const gate = new CombinedRegressionGate({ evidenceRoot: path.join(root, "e"), isolation: new WorktreeIsolationSelector({ guard: new TierCRestrictedTokenProvider() }) });
  try {
    const r = await gate.run({ repo, worktree: repo, baseSha: sha, headSha: sha });
    const build = r.steps.find((s) => s.step === "build");
    expect(build?.trace).toContain("SAY PRE");
    expect(build?.trace).toContain("PIPED SAY TWO WORDS");
    expect(build?.trace).toContain("SAY POST");
    expect(build?.ok).toBe(true);
  } finally {
    gate.close();
    try { rmSync(root, { recursive: true, force: true }); } catch {
      // Best-effort cleanup: a folder a child process still holds is left for the OS to clear.
    }
  }
}, 180_000);
