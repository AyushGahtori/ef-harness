// covers: see ledger
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { openProjectStateDb } from "@ef-harness/db";
import { runGit } from "@ef-harness/test-kit";
import { LeaseExpiredError, NamespaceViolationError, RefLeaseHeldError, StaleRefLeaseError, ZERO_OID, bindRefLeaseStateDb, createDirectGitRunner, issueLandingAuthorization, RefLeaseManager, type GitExecRequest, type GitRunner } from "../../src/refs/index.js";

const INTEGRATION = "refs/heads/harness/integration";
const cleaners: Array<() => void> = [];

afterEach(() => {
  for (const clean of cleaners.splice(0)) {
    try {
      clean();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/ENOTEMPTY|EBUSY|EPERM|ENOENT/.test(message)) throw error;
    }
  }
});

describe("ref lease manager (system core)", () => {
  it("fences leases by epoch and rejects a stale holder before git", async () => {
    const repo = initRepo();
    const root = rev(repo);
    point(repo, INTEGRATION, root);
    const next = child(repo, root, "next");
    let now = 1_000_000;
    const runner = new RecordingGitRunner(createDirectGitRunner());
    const { manager } = openManager(repo, { clock: () => now, git: runner });

    const first = await manager.acquireRefLease({ ref: INTEGRATION, holder: "holder-a", ttlMs: 5_000 });
    expect(first).toMatchObject({ epoch: 1, holder: "holder-a", expectedSha: root, expiresAt: 1_005_000 });
    await expect(manager.acquireRefLease({ ref: INTEGRATION, holder: "holder-b", ttlMs: 5_000 })).rejects.toThrow(
      RefLeaseHeldError,
    );
    expect(manager.readRefLease(INTEGRATION)?.epoch).toBe(1);

    now = 1_004_000;
    const renewed = await manager.renewRefLease({
      ref: INTEGRATION,
      holder: "holder-a",
      epoch: 1,
      ttlMs: 5_000,
    });
    expect(renewed).toMatchObject({ epoch: 1, expiresAt: 1_009_000 });

    now = 1_009_000;
    await expect(
      manager.renewRefLease({ ref: INTEGRATION, holder: "holder-a", epoch: 1, ttlMs: 5_000 }),
    ).rejects.toThrow(LeaseExpiredError);
    const beforeExpired = runner.calls.length;
    await expect(
      manager.advanceRefCas({
        ref: INTEGRATION,
        holder: "holder-a",
        epoch: 1,
        newSha: next,
        expectedOldSha: root,
      }),
    ).rejects.toThrow(LeaseExpiredError);
    expect(updateRefs(runner.calls.slice(beforeExpired))).toEqual([]);
    expect(rev(repo, INTEGRATION)).toBe(root);

    const second = await manager.acquireRefLease({ ref: INTEGRATION, holder: "holder-b", ttlMs: 5_000 });
    expect(second.epoch).toBe(2);
    const beforeStale = runner.calls.length;
    await expect(
      manager.advanceRefCas({
        ref: INTEGRATION,
        holder: "holder-a",
        epoch: 1,
        newSha: next,
        expectedOldSha: root,
      }),
    ).rejects.toThrow(StaleRefLeaseError);
    expect(updateRefs(runner.calls.slice(beforeStale))).toEqual([]);
    expect(rev(repo, INTEGRATION)).toBe(root);

    const advanced = await manager.advanceRefCas({
      ref: INTEGRATION,
      holder: "holder-b",
      epoch: 2,
      newSha: next,
      expectedOldSha: root,
    });
    expect(advanced).toEqual({ ok: true, ref: INTEGRATION, newSha: next, previousSha: root });
    expect(rev(repo, INTEGRATION)).toBe(next);
    expect(manager.readRefLease(INTEGRATION)?.expectedSha).toBe(next);
  });

  it("blocks developer branches without landing authorization and allows a consented landing", async () => {
    const repo = initRepo();
    const root = rev(repo);
    const next = child(repo, root, "land");
    point(repo, "refs/heads/develop", root);
    const runner = new RecordingGitRunner(createDirectGitRunner());
    const { manager } = openManager(repo, {
      git: runner,
      developerBaseRef: "refs/heads/develop",
    });

    const before = runner.calls.length;
    await expect(
      manager.advanceRefCas({ ref: "refs/heads/main", newSha: next, expectedOldSha: root }),
    ).rejects.toThrow(NamespaceViolationError);
    await expect(
      manager.advanceRefCas({ ref: "refs/heads/MAIN", newSha: next, expectedOldSha: root }),
    ).rejects.toThrow(NamespaceViolationError);
    await expect(
      manager.advanceRefCas({ ref: "refs/heads/develop", newSha: next, expectedOldSha: root }),
    ).rejects.toThrow(NamespaceViolationError);
    await expect(
      manager.advanceRefCas({ ref: "refs/heads/topic", newSha: next, expectedOldSha: root }),
    ).rejects.toThrow(NamespaceViolationError);
    expect(updateRefs(runner.calls.slice(before))).toEqual([]);
    expect(rev(repo, "refs/heads/main")).toBe(root);
    expect(rev(repo, "refs/heads/develop")).toBe(root);

    expect(() =>
      issueLandingAuthorization({
        ref: "refs/heads/topic",
        consentedBy: "Ada",
        expiresAtMs: Date.now() + 60_000,
        userConsent: true,
        developerBaseRef: "refs/heads/develop",
      }),
    ).toThrow(NamespaceViolationError);

    const expired = issueLandingAuthorization({
      ref: "refs/heads/main",
      consentedBy: "Ada",
      expiresAtMs: 1,
      userConsent: true,
    });
    await expect(
      manager.advanceRefCas({
        ref: "refs/heads/main",
        newSha: next,
        expectedOldSha: root,
        landingAuthorization: expired,
      }),
    ).rejects.toThrow(NamespaceViolationError);

    const mainAuth = issueLandingAuthorization({
      ref: "refs/heads/main",
      consentedBy: "Ada Lovelace",
      expiresAtMs: Date.now() + 60_000,
      userConsent: true,
    });
    expect(
      await manager.advanceRefCas({
        ref: "refs/heads/main",
        newSha: next,
        expectedOldSha: root,
        landingAuthorization: mainAuth,
      }),
    ).toMatchObject({ ok: true, newSha: next });
    expect(rev(repo, "refs/heads/main")).toBe(next);

    const developAuth = issueLandingAuthorization({
      ref: "refs/heads/develop",
      consentedBy: "Ada Lovelace",
      expiresAtMs: Date.now() + 60_000,
      userConsent: true,
      developerBaseRef: "refs/heads/develop",
    });
    expect(
      await manager.advanceRefCas({
        ref: "refs/heads/develop",
        newSha: next,
        expectedOldSha: root,
        landingAuthorization: developAuth,
      }),
    ).toMatchObject({ ok: true, newSha: next });

    const snapshot = await manager.advanceRefCas({
      ref: "refs/harness/snapshots/proj/1",
      newSha: root,
      expectedOldSha: ZERO_OID,
    });
    expect(snapshot).toMatchObject({ ok: true });
    expect(rev(repo, "refs/harness/snapshots/proj/1")).toBe(root);
    const attempt = await manager.advanceRefCas({
      ref: "refs/heads/harness/t/T03b/2",
      newSha: root,
      expectedOldSha: ZERO_OID,
    });
    expect(attempt).toMatchObject({ ok: true });
    const checkpoint = await manager.advanceRefCas({
      ref: "refs/harness/checkpoints/T03b/1",
      newSha: root,
      expectedOldSha: ZERO_OID,
    });
    expect(checkpoint).toMatchObject({ ok: true });
    const state = await manager.advanceRefCas({
      ref: "refs/heads/harness-state",
      newSha: root,
      expectedOldSha: ZERO_OID,
    });
    expect(state).toMatchObject({ ok: true });
  });

});

function openLeaseDb(repo: string) {
  const stateDb = openProjectStateDb({
    projectId: "C15Refs",
    rootDir: path.join(repo, "harness-home"),
  });
  const database = bindRefLeaseStateDb(stateDb);
  cleaners.push(() => database.close());
  return database;
}

function openManager(
  repo: string,
  options?: {
    readonly clock?: () => number;
    readonly env?: NodeJS.ProcessEnv;
    readonly developerBaseRef?: string;
    readonly git?: GitRunner;
  },
): { manager: RefLeaseManager } {
  const database = openLeaseDb(repo);
  const manager = new RefLeaseManager({
    database,
    git: options?.git ?? createDirectGitRunner(),
    repoPath: repo,
    ...(options?.clock ? { clock: options.clock } : {}),
    ...(options?.env ? { env: options.env } : {}),
    ...(options?.developerBaseRef ? { developerBaseRef: options.developerBaseRef } : {}),
  });
  return { manager };
}

function initRepo(): string {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "ef-refs-"));
  cleaners.push(() => fs.rmSync(repo, { recursive: true, force: true }));
  gitExec(repo, ["init", "-b", "main"]);
  gitExec(repo, ["config", "user.name", "Ada Lovelace"]);
  gitExec(repo, ["config", "user.email", "ada@example.com"]);
  gitExec(repo, ["config", "commit.gpgsign", "false"]);
  fs.writeFileSync(path.join(repo, "README.md"), "init\n");
  gitExec(repo, ["add", "README.md"]);
  gitExec(repo, ["commit", "-m", "init"]);
  return repo;
}

function rev(repo: string, ref = "HEAD"): string {
  return gitExec(repo, ["rev-parse", "--verify", "--end-of-options", ref]);
}

function point(repo: string, ref: string, sha: string): void {
  gitExec(repo, ["update-ref", ref, sha]);
}

function child(repo: string, parent: string, message: string): string {
  const tree = gitExec(repo, ["rev-parse", `${parent}^{tree}`]);
  return commitMessage(repo, tree, parent, `${message}\n`);
}

function commitMessage(repo: string, tree: string, parent: string, message: string): string {
  const stdin = message.endsWith("\n") ? message : `${message}\n`;
  return gitExec(repo, ["commit-tree", tree, "-p", parent, "-F", "-"], stdin);
}




function gitExec(repo: string, args: readonly string[], stdin?: string): string {
  if (stdin === undefined) return runGit(repo, args);
  const result = spawnSync("git", args, {
    cwd: repo,
    encoding: "utf8",
    shell: false,
    windowsHide: true,
    ...(stdin !== undefined ? { input: stdin } : {}),
  });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr || result.stdout}`);
  }
  return result.stdout.trim();
}

function updateRefs(calls: readonly GitExecRequest[]): readonly (readonly string[])[] {
  return calls.filter((call) => call.args[0] === "update-ref").map((call) => call.args);
}

class RecordingGitRunner implements GitRunner {
  readonly calls: GitExecRequest[] = [];

  constructor(private readonly inner: GitRunner) {}

  resolveGitBinary(): Promise<string> {
    return this.inner.resolveGitBinary();
  }

  execGit(request: GitExecRequest): ReturnType<GitRunner["execGit"]> {
    this.calls.push(request);
    return this.inner.execGit(request);
  }
}

