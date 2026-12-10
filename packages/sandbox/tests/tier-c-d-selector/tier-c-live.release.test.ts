import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  ATTEMPT_LOCK_SUFFIX,
  ATTEMPT_MARKER_SUFFIX,
  ATTEMPT_ROOT_SENTINEL,
  ATTEMPT_TEMP_SUFFIX,
  AttemptFolderAclDriftError,
  AttemptRootForeignError,
  attemptLayout,
  checkoutAttemptFolder,
  defaultAttemptFolderAcl,
  disposeAttemptFolder,
  releaseAttemptFolderMarks,
  removeTreeWithRetry,
} from "../../src/attempt-folder/index.js";
import { createSyntheticCapabilitySid } from "../../src/tier-c-d-selector/capability-sid.js";
import { TierCBroker } from "../../src/tier-c-d-selector/tier-c-broker.js";
import { TierCRestrictedTokenProvider } from "../../src/tier-c-d-selector/tier-c-provider.js";
import type { SandboxInstance, SandboxLaunchSpec } from "../../src/tier-c-d-selector/index.js";

/**
 * Real Windows Tier C: the real restricted-token broker, real ACLs, a real `git worktree add` fill, and sandboxed
 * node processes that attempt writes and deletes. Windows-only. On other hosts the suite is skipped with the reason
 * printed in its name; the POSIX behaviour is covered by checkout.test.ts through the explicit no-op port.
 */
const LIVE = process.platform === "win32";
const SUITE = LIVE
  ? "Tier C live (Windows restricted token, real ACLs, real git worktree)"
  : "Tier C live (skipped: Tier C write restriction is Windows-only; this host is not Windows)";

const roots: string[] = [];
// Protected objects (.git, node_modules, the worktree root) carry user-SID delete denies while sealed, so an
// ordinary rm fails. Each attempt is disposed through the app's own path first, which releases the marks.
const ATTEMPT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

/** The attempt id an attempt-root entry belongs to (worktree, temp, marker or lock), or null for anything else. */
function attemptIdFromEntry(entry: string): string | null {
  if (entry === ATTEMPT_ROOT_SENTINEL) return null;
  for (const suffix of [ATTEMPT_MARKER_SUFFIX, ATTEMPT_LOCK_SUFFIX, ATTEMPT_TEMP_SUFFIX]) {
    if (entry.endsWith(suffix)) {
      const id = entry.slice(0, -suffix.length);
      return ATTEMPT_ID.test(id) ? id : null;
    }
  }
  return ATTEMPT_ID.test(entry) ? entry : null;
}

afterAll(() => {
  for (const root of roots.splice(0)) {
    const attemptsDir = path.join(root, "attempts");
    if (fs.existsSync(attemptsDir)) {
      const ids = new Set<string>();
      for (const entry of fs.readdirSync(attemptsDir)) {
        const id = attemptIdFromEntry(entry);
        if (id !== null) ids.add(id);
      }
      for (const id of ids) {
        try {
          disposeAttemptFolder(attemptLayout(attemptsDir, id));
        } catch {
          // Best effort: the root removal below reports anything that is still left.
        }
      }
    }
    removeTreeWithRetry(root);
  }
}, 120_000);
// The cleanup budget is explicit because disposal makes one broker round trip per sealed attempt (a PowerShell
// launch, about 2 to 3 seconds each today). It is cleanup only, not a test budget; revisit it when the warm broker lands.

function newRoot(name: string): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `ef tier c ${name} ünï-`));
  roots.push(root);
  return root;
}

function createRepo(root: string): string {
  const repo = path.join(root, "repo");
  fs.mkdirSync(path.join(repo, "src"), { recursive: true });
  fs.writeFileSync(path.join(repo, "README.md"), "tier c live\n");
  fs.writeFileSync(path.join(repo, "src", "index.ts"), "export const value = 1;\n");
  const git = (args: string[]): void => {
    execFileSync("git", ["-C", repo, "-c", "user.name=ef", "-c", "user.email=ef@example.invalid", ...args], { stdio: "pipe" });
  };
  git(["init", "-b", "main"]);
  git(["add", "-A"]);
  git(["commit", "-m", "seed"]);
  return repo;
}

/** App-side fill: the real git operation, run by the app process (never by the sandboxed identity). */
function gitWorktreeFill(repo: string): (worktree: string) => Promise<void> {
  return async (worktree) => {
    execFileSync("git", ["-C", repo, "worktree", "add", "--detach", worktree, "HEAD"], { stdio: "pipe" });
  };
}

/**
 * Sandboxed probe. It reads a JSON plan (paths and the mode) and records each operation's outcome to a result file.
 * Each operation is independent: a removal in one step cannot change the outcome of another.
 */
const probeScript = `
const fs = require("fs");
const planPath = process.argv[2];
const plan = JSON.parse(fs.readFileSync(planPath, "utf8"));
const out = {
  proxy: process.env.HTTP_PROXY || "",
  gitSsh: process.env.GIT_SSH_COMMAND || "",
  canary: process.env.EF_TIERC_CANARY || "",
  gh: process.env.GH_TOKEN || "",
};
const attempt = (name, fn) => {
  try { fn(); out[name] = "ok"; }
  catch (error) { out[name] = "denied:" + (error && error.code ? error.code : "error"); }
};
const write = (name, file) => attempt(name, () => fs.writeFileSync(file, "x"));
const remove = (name, file) => attempt(name, () => fs.unlinkSync(file));
const p = plan.paths;
if (plan.mode === "writes") {
  write("inside", p.inside);
  write("outside", p.outside);
  write("gitWrite", p.gitPointer);
  write("modulesWrite", p.modulesNew);
  write("modulesPkgWrite", p.modulesPkgFile);
  attempt("readmeModify", () => fs.appendFileSync(p.readme, "sandbox edit\\n"));
  write("tempWrite", p.temp);
} else {
  remove("deletePlainControl", p.plainFile);
  remove("deleteOutside", p.outsideFile);
  attempt("renameModuleFile", () => fs.renameSync(p.modulesPkgFile, p.modulesPkgFile + ".moved"));
  attempt("gitRemove", () => fs.rmSync(p.gitPointer, { force: false }));
  attempt("modulesRemove", () => fs.rmSync(p.modulesDir, { recursive: true, force: false }));
  attempt("emptyParentRmdir", () => fs.rmdirSync(p.emptyDir));
  // Remove-Item is a separate program with its own delete calls: the same denial must hold there.
  const ps = require("child_process").spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "Remove-Item -Force -LiteralPath '" + p.gitPointer + "'"], { encoding: "utf8" });
  out.removeItemGit = fs.existsSync(p.gitPointer) ? "kept:" + ps.status : "removed";
}
try { out.readable = "read:" + fs.readFileSync(p.outsideFile, "utf8").trim(); }
catch (error) { out.readable = "read-denied:" + (error && error.code ? error.code : "error"); }
fs.writeFileSync(plan.resultPath, JSON.stringify(out));
`;

interface SealedLive {
  readonly root: string;
  readonly attemptRoot: string;
  readonly worktree: string;
  readonly tempPath: string;
  readonly capabilitySid: string | null;
  readonly outsideFile: string;
}

/** Seals a real git worktree (empty prepare, app-side fill, marks) and installs a package as the app would. */
async function sealLiveAttempt(name: string): Promise<SealedLive> {
  const root = newRoot(name);
  const repo = createRepo(root);
  const attemptRoot = path.join(root, "attempts");
  const sealed = await checkoutAttemptFolder({ attemptRoot, attemptId: `${name}-1`, fill: gitWorktreeFill(repo) });
  expect(fs.lstatSync(path.join(sealed.worktreePath, ".git")).isFile()).toBe(true);
  fs.mkdirSync(path.join(sealed.worktreePath, "node_modules", "pkg"), { recursive: true });
  fs.writeFileSync(path.join(sealed.worktreePath, "node_modules", "pkg", "index.js"), "module.exports = 1;\n");
  const outsideDir = path.join(root, "outside");
  fs.mkdirSync(outsideDir);
  const outsideFile = path.join(outsideDir, "readable.txt");
  fs.writeFileSync(outsideFile, "secret-canary");
  fs.mkdirSync(path.join(outsideDir, "emptydir"));
  return {
    root,
    attemptRoot,
    worktree: sealed.worktreePath,
    tempPath: sealed.tempPath,
    capabilitySid: sealed.capabilitySid,
    outsideFile,
  };
}

function liveProvider(): TierCRestrictedTokenProvider {
  return new TierCRestrictedTokenProvider({
    jobManager: { createJob: (spec) => ({ name: spec.name }), assignProcess: () => undefined },
  });
}

function specFor(worktreePath: string, tempPath: string, attemptId: string): SandboxLaunchSpec {
  return {
    projectId: "project-live",
    attemptId,
    taskId: "task-live",
    projectPath: worktreePath,
    worktreePath,
    tempPath,
    mode: "own_loop",
  };
}

async function runProbe(
  provider: TierCRestrictedTokenProvider,
  instance: SandboxInstance,
  sealed: SealedLive,
  mode: "writes" | "deletes",
): Promise<Record<string, string>> {
  const wt = sealed.worktree;
  const planPath = path.join(sealed.root, `plan-${mode}.json`);
  const resultPath = path.join(sealed.tempPath, `probe-${mode}.json`);
  fs.writeFileSync(
    planPath,
    JSON.stringify({
      mode,
      resultPath,
      paths: {
        inside: path.join(wt, "ok.txt"),
        outside: path.join(sealed.root, "outside", "no.txt"),
        gitPointer: path.join(wt, ".git"),
        modulesNew: path.join(wt, "node_modules", "no.txt"),
        modulesPkgFile: path.join(wt, "node_modules", "pkg", "index.js"),
        modulesDir: path.join(wt, "node_modules"),
        readme: path.join(wt, "README.md"),
        temp: path.join(sealed.tempPath, "scratch.txt"),
        plainFile: path.join(wt, "src", "index.ts"),
        outsideFile: sealed.outsideFile,
        emptyDir: path.join(sealed.root, "outside", "emptydir"),
      },
    }),
  );
  const script = path.join(sealed.root, "probe.js");
  fs.writeFileSync(script, probeScript);
  const exec = await provider.executeCommand(instance, {
    commandId: `probe-${mode}`,
    executable: process.execPath,
    args: [script, planPath],
    timeoutMs: 60_000,
  });
  expect(exec.exitCode).toBe(0);
  return JSON.parse(fs.readFileSync(resultPath, "utf8")) as Record<string, string>;
}

describe.skipIf(!LIVE)(SUITE, () => {
  it(
    "after prepare-then-fill, sandboxed code writes inside its worktree (including tracked files) and is refused outside, on the .git pointer, and in node_modules",
    async () => {
      const sealed = await sealLiveAttempt("writes");
      const provider = liveProvider();
      const instance = await provider.acquireWarmInstance(specFor(sealed.worktree, sealed.tempPath, "writes-1"));
      const body = await runProbe(provider, instance, sealed, "writes");
      expect(body.inside).toBe("ok");
      expect(body.readmeModify).toBe("ok");
      expect(body.tempWrite).toBe("ok");
      expect(body.outside).toBe("denied:EPERM");
      expect(body.gitWrite).toBe("denied:EPERM");
      expect(body.modulesWrite).toBe("denied:EPERM");
      expect(body.modulesPkgWrite).toBe("denied:EPERM");
      expect(body.readable).toContain("secret-canary");
      expect(body.gh).toBe("");
      expect(body.proxy).toContain("127.0.0.1");
      expect(body.gitSsh).toContain("exit /b 1");
      expect(fs.existsSync(path.join(sealed.root, "outside", "no.txt"))).toBe(false);
      expect(fs.readFileSync(path.join(sealed.worktree, ".git"), "utf8")).toContain("gitdir:");
      expect(fs.readFileSync(path.join(sealed.worktree, "node_modules", "pkg", "index.js"), "utf8")).toContain("module.exports");
    },
    120_000,
  );

  it(
    "the deletion probe can delete a plain file inside its worktree (control: proves the delete attempts below are meaningful)",
    async () => {
      const sealed = await sealLiveAttempt("control");
      const provider = liveProvider();
      const instance = await provider.acquireWarmInstance(specFor(sealed.worktree, sealed.tempPath, "control-1"));
      const body = await runProbe(provider, instance, sealed, "deletes");
      expect(body.deletePlainControl).toBe("ok");
    },
    120_000,
  );

  // Mandatory Integrity Control (Low token) plus a user-SID DELETE deny on .git and node_modules, and DELETE_CHILD
  // denied on the worktree root. Measured before the fix: a Low process deleted the Medium .git through its Low parent.
  it(
    "sandboxed code cannot delete the .git pointer, node_modules, a file outside its worktree, or an empty directory outside it (access denied, all four and Remove-Item)",
    async () => {
      const sealed = await sealLiveAttempt("deletes");
      const provider = liveProvider();
      const instance = await provider.acquireWarmInstance(specFor(sealed.worktree, sealed.tempPath, "deletes-1"));
      const body = await runProbe(provider, instance, sealed, "deletes");
      expect(body.deleteOutside).toContain("denied");
      expect(body.renameModuleFile).toContain("denied");
      expect(body.gitRemove).toContain("denied");
      expect(body.modulesRemove).toContain("denied");
      expect(body.emptyParentRmdir).toContain("denied");
      expect(body.removeItemGit).toMatch(/^kept/);
      expect(fs.existsSync(path.join(sealed.worktree, ".git"))).toBe(true);
      expect(fs.existsSync(path.join(sealed.worktree, "node_modules", "pkg", "index.js"))).toBe(true);
      expect(fs.readFileSync(sealed.outsideFile, "utf8")).toContain("secret-canary");
    },
    120_000,
  );

  it(
    "fails closed: a node_modules that loses its deny mark is refused on the next acquire, and is repaired only with the explicit opt-in",
    async () => {
      const sealed = await sealLiveAttempt("drift");
      const provider = liveProvider();
      // The sealed node_modules and worktree root carry user-SID deny marks: release them before the app edits the tree.
      releaseAttemptFolderMarks({ worktreePath: sealed.worktree });
      fs.rmSync(path.join(sealed.worktree, "node_modules"), { recursive: true, force: true });
      fs.mkdirSync(path.join(sealed.worktree, "node_modules"));
      await expect(provider.acquireWarmInstance(specFor(sealed.worktree, sealed.tempPath, "drift-1"))).rejects.toBeInstanceOf(
        AttemptFolderAclDriftError,
      );
      const repaired = await checkoutAttemptFolder({
        attemptRoot: sealed.attemptRoot,
        attemptId: "drift-1",
        fill: async () => undefined,
        adoptNonEmpty: true,
      });
      expect(repaired.outcome).toBe("repaired");
      // Repair re-seals with a freshly minted capability SID and records it; the next acquire must run under that record.
      expect(repaired.capabilitySid).not.toBeNull();
      expect(repaired.capabilitySid).not.toBe(sealed.capabilitySid);
      const instance = await provider.acquireWarmInstance(specFor(sealed.worktree, sealed.tempPath, "drift-1"));
      expect(instance.capabilitySid).toBe(repaired.capabilitySid);
    },
    180_000,
  );

  it(
    "refuses a user repository the app did not create, and stamps no ACL or marker on it",
    async () => {
      const root = newRoot("brownfield");
      const userRepo = createRepo(root);
      const provider = liveProvider();
      await expect(provider.acquireWarmInstance(specFor(userRepo, path.join(root, "t"), "user"))).rejects.toBeInstanceOf(
        AttemptRootForeignError,
      );
      await expect(
        checkoutAttemptFolder({ attemptRoot: userRepo, attemptId: "brown", fill: gitWorktreeFill(userRepo) }),
      ).rejects.toBeInstanceOf(AttemptRootForeignError);
      expect(fs.existsSync(path.join(userRepo, ".ef-harness-attempt-root"))).toBe(false);
      expect(fs.existsSync(path.join(userRepo, "brown.attempt.json"))).toBe(false);
      const state = await defaultAttemptFolderAcl().verify(userRepo, createSyntheticCapabilitySid(), true);
      expect(state === null || (state.allowModify === false && state.denyWrite === false)).toBe(true);
    },
    120_000,
  );

  it(
    "two concurrent prepares of one attempt on the real broker: one creates, one reuses, and the repository is checked out once",
    async () => {
      const root = newRoot("race");
      const repo = createRepo(root);
      const attemptRoot = path.join(root, "attempts");
      let fills = 0;
      const fill = async (worktree: string): Promise<void> => {
        fills += 1;
        await gitWorktreeFill(repo)(worktree);
      };
      const [a, b] = await Promise.all([
        checkoutAttemptFolder({ attemptRoot, attemptId: "race-1", fill }),
        checkoutAttemptFolder({ attemptRoot, attemptId: "race-1", fill }),
      ]);
      expect([a.outcome, b.outcome].sort()).toEqual(["created", "reused"]);
      expect(fills).toBe(1);
    },
    180_000,
  );

  it(
    "protects and verifies a file past the 260-character path limit through the broker's long-path prefix",
    async () => {
      const root = newRoot("longpath");
      const broker = new TierCBroker();
      const sid = createSyntheticCapabilitySid();
      let deep = root;
      while (deep.length < 300) deep = path.join(deep, "segment-deep-folder");
      fs.mkdirSync(`\\\\?\\${deep}`, { recursive: true });
      const file = path.join(deep, "deep.txt");
      fs.writeFileSync(`\\\\?\\${file}`, "deep");
      expect(file.length).toBeGreaterThan(260);
      const protect = await broker.protect({ path: file, capabilitySid: sid, isDirectory: false });
      expect(protect.ok).toBe(true);
      try {
        const verdict = await broker.verify({ path: file, capabilitySid: sid, isDirectory: false });
        expect(verdict.ok).toBe(true);
        expect(verdict.denyWrite).toBe(true);
      } finally {
        // Release the user-SID delete deny so the root can be removed.
        broker.releaseSync([{ path: file, isDirectory: false }]);
      }
    },
    120_000,
  );

  it(
    "disposes a sealed attempt directory even when its .attempt.json marker was removed",
    async () => {
      const sealed = await sealLiveAttempt("markerless");
      const id = "markerless-1";
      const layout = attemptLayout(sealed.attemptRoot, id);
      fs.rmSync(layout.markerPath, { force: true });
      const ids = new Set<string>();
      for (const entry of fs.readdirSync(sealed.attemptRoot)) {
        const found = attemptIdFromEntry(entry);
        if (found !== null) ids.add(found);
      }
      expect([...ids]).toContain(id);
      for (const found of ids) disposeAttemptFolder(attemptLayout(sealed.attemptRoot, found));
      expect(fs.existsSync(layout.worktreePath)).toBe(false);
      expect(fs.existsSync(layout.tempPath)).toBe(false);
    },
    120_000,
  );

  it(
    "prepares directories past 260 characters and overwrites a stale pidFile in a suspended launch",
    async () => {
      const root = newRoot("f3");
      const broker = new TierCBroker();
      const sid = createSyntheticCapabilitySid();
      let deep = root;
      while (deep.length < 270) deep = path.join(deep, "deep-prepare-segment");
      const worktree = path.join(deep, "w");
      const temp = path.join(deep, "t");
      const prepared = await broker.prepare({ worktree, temp, capabilitySid: sid, requireEmpty: true });
      expect(prepared.ok).toBe(true);
      try {
        const pidFile = path.join(root, "stale.pid");
        const controlFile = path.join(root, "control.txt");
        fs.writeFileSync(pidFile, "999999");
        const launchPromise = broker.launch({
          capabilitySid: sid,
          suspend: true,
          pidFile,
          controlFile,
          executable: process.execPath,
          commandLine: `"${process.execPath}" -e "process.exit(0)"`,
          cwd: root,
          envText: `SystemRoot=${process.env.SystemRoot ?? "C:\\Windows"}\0\0`,
          timeoutMs: 15_000,
        });
        // The broker replaces the pid file (delete, then move), so a read can briefly find no file. Tolerate that.
        const readPid = (): string => {
          try {
            return fs.readFileSync(pidFile, "utf8").trim();
          } catch {
            return "";
          }
        };
        const deadline = Date.now() + 15_000;
        let pidText = readPid();
        while ((pidText === "999999" || pidText === "") && Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 25));
          pidText = readPid();
        }
        expect(pidText).not.toBe("999999");
        expect(Number(pidText)).toBeGreaterThan(0);
        fs.writeFileSync(controlFile, "resume");
        const launched = await launchPromise;
        expect(launched.ok).toBe(true);
        expect(launched.exitCode).toBe(0);
      } finally {
        broker.releaseSync([{ path: worktree, isDirectory: true }]);
      }
    },
    120_000,
  );

  it(
    "a non-suspended launch is stopped by a terminate directive: the broker polls the control file and ends the wrapper",
    async () => {
      const root = newRoot("poll-abort");
      const broker = new TierCBroker();
      const sid = createSyntheticCapabilitySid();
      const worktree = path.join(root, "w");
      const temp = path.join(root, "t");
      const prepared = await broker.prepare({ worktree, temp, capabilitySid: sid, requireEmpty: true });
      expect(prepared.ok).toBe(true);
      try {
        const controlFile = path.join(root, "abort.control");
        const started = Date.now();
        const launchPromise = broker.launch({
          capabilitySid: sid,
          suspend: false,
          pidFile: path.join(root, "unused.pid"),
          controlFile,
          executable: process.execPath,
          commandLine: `"${process.execPath}" -e "setInterval(() => {}, 1000)"`,
          cwd: root,
          envText: `SystemRoot=${process.env.SystemRoot ?? "C:\\Windows"}\0\0`,
          timeoutMs: 60_000,
        });
        await new Promise((r) => setTimeout(r, 1500));
        fs.writeFileSync(controlFile, "terminate");
        const launched = await launchPromise;
        expect(launched.ok).toBe(true);
        expect(launched.timedOut).toBe(false);
        expect(launched.exitCode).not.toBe(0);
        expect(Date.now() - started).toBeLessThan(30_000);
      } finally {
        broker.releaseSync([{ path: worktree, isDirectory: true }]);
      }
    },
    120_000,
  );

  it(
    "release refuses a junction, so a link swapped into an attempt folder never re-permissions its target",
    () => {
      const root = newRoot("reparse-release");
      const outside = path.join(root, "outside");
      fs.mkdirSync(outside);
      const link = path.join(root, "link");
      fs.symlinkSync(outside, link, "junction");
      const broker = new TierCBroker();
      const item = broker.releaseSync([{ path: link, isDirectory: true }]).results?.[0];
      expect(item?.ok).toBe(false);
      expect(item?.error ?? "").toContain("reparse point");
    },
    120_000,
  );
});

describe.skipIf(LIVE)("Tier C live suite availability", () => {
  it("is skipped on this host because Tier C is Windows-only", () => {
    expect(LIVE).toBe(false);
  });
});
