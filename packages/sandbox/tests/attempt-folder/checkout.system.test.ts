// covers: AREA-SANDBOX — prepares an empty folder, fills it once, marks .git and creates node_modules before returning
import { useTestClock } from "@ef-harness/test-kit";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AttemptFolderAclDriftError,
  AttemptFolderBusyError,
  AttemptFolderFillError,
  AttemptFolderInvalidIdError,
  AttemptFolderLinkRefusedError,
  AttemptRootForeignError,
  NOOP_ATTEMPT_FOLDER_ACL,
  attemptLayout,
  checkoutAttemptFolder,
  createTierCAttemptFolderAcl,
  disposeAttemptFolder,
  type AttemptAclState,
  type AttemptFolderAclPort,
  type CheckoutAttemptFolderRequest,
  type WalkCounts,
} from "../../src/attempt-folder/index.js";
import { WorktreeNotEmptyError } from "../../src/tier-c-d-selector/index.js";

/**
 * Named test double for the ACL port. It records every mark the helper applies and answers verify from a table,
 * so ordering and drift logic are testable on every host. Live ACL behaviour is covered by tier-c-live.test.ts
 * against the real broker on Windows.
 */
const LOW_LABEL = "S:AI(ML;OICI;NW;;;LW)";
const FILE_MEDIUM_LABEL = "S:AI(ML;;NW;;;ME)";
const DIR_MEDIUM_LABEL = "S:AI(ML;OICI;NW;;;ME)";

class RecordingAclDouble implements AttemptFolderAclPort {
  readonly enforced = true;
  readonly calls: string[] = [];
  readonly protects: Array<{ target: string; isDirectory: boolean }> = [];
  readonly denied = new Set<string>();
  /** Targets the double has labelled Low (worktree and temp, set in prepareEmpty). */
  private readonly lowLabelled = new Set<string>();
  /** Targets carrying a user-SID DELETE deny on the object itself (.git pointer, node_modules). */
  private readonly userDeniedDelete = new Set<string>();
  /** Targets carrying a user-SID DELETE_CHILD deny (worktree root). */
  private readonly userDeniedDeleteChild = new Set<string>();
  /** Pool trees labelled Medium by protectPool (no capability deny, no user deny). */
  private readonly poolLabelled = new Set<string>();
  walkFailuresRemaining = 0;
  private counter = 0;
  private readonly missingMarks = new Set<string>();

  newCapabilitySid(): string {
    this.counter += 1;
    return `S-1-5-21-7-7-7-${1000 + this.counter}`;
  }

  async prepareEmpty(input: { worktree: string; temp: string; capabilitySid: string; requireEmpty?: boolean }): Promise<void> {
    this.calls.push(`prepare:${path.basename(input.worktree)}`);
    this.lowLabelled.add(input.worktree);
    this.lowLabelled.add(input.temp);
    this.userDeniedDeleteChild.add(input.worktree);
  }

  async protect(target: string, _sid: string, isDirectory: boolean): Promise<void> {
    this.calls.push(`protect:${path.basename(target)}`);
    this.protects.push({ target, isDirectory });
    this.denied.add(target);
    this.userDeniedDelete.add(target);
    this.missingMarks.delete(target);
  }

  async protectPool(target: string): Promise<void> {
    this.calls.push(`protect-pool:${path.basename(target)}`);
    this.poolLabelled.add(target);
  }

  async verify(target: string, _sid: string, isDirectory: boolean): Promise<AttemptAclState | null> {
    // Worktree and temp always carry the grant here; a deny mark is present only if applied and not removed since.
    const denyWrite = this.denied.has(target) && !this.missingMarks.has(target);
    const label = this.lowLabelled.has(target)
      ? LOW_LABEL
      : denyWrite || this.poolLabelled.has(target)
        ? (isDirectory ? DIR_MEDIUM_LABEL : FILE_MEDIUM_LABEL)
        : "";
    const userDenyDelete = this.userDeniedDelete.has(target);
    const userDenyDeleteChild = this.userDeniedDeleteChild.has(target);
    const userDeny = userDenyDelete || userDenyDeleteChild;
    return {
      exists: true,
      reparse: false,
      allowModify: true,
      denyWrite,
      userDeny,
      userDenyDelete,
      userDenyDeleteChild,
      label,
      acl: `acl:${denyWrite ? "deny" : "allow"}:${userDeny ? "user-deny" : "no-user-deny"}`,
    };
  }

  releaseSync(targets: ReadonlyArray<{ target: string; isDirectory: boolean }>): void {
    for (const item of targets) {
      this.calls.push(`release:${path.basename(item.target)}`);
      this.userDeniedDelete.delete(item.target);
      this.userDeniedDeleteChild.delete(item.target);
    }
  }

  /** Simulates a user-SID DELETE deny that a later actor removed (the .git pointer or node_modules). */
  removeUserDenyDelete(target: string): void {
    this.userDeniedDelete.delete(target);
  }

  /** Simulates a user-SID DELETE_CHILD deny that a later actor removed (the worktree root). */
  removeUserDenyDeleteChild(target: string): void {
    this.userDeniedDeleteChild.delete(target);
  }

  /** Simulates the wrong flavour of deny on an object: a DELETE deny where DELETE_CHILD was required. */
  addUserDenyDelete(target: string): void {
    this.userDeniedDelete.add(target);
  }

  /** Simulates the wrong flavour of deny on an object: a DELETE_CHILD deny where DELETE was required. */
  addUserDenyDeleteChild(target: string): void {
    this.userDeniedDeleteChild.add(target);
  }

  async verifyAll(items: ReadonlyArray<{ target: string; capabilitySid: string; isDirectory: boolean }>): Promise<ReadonlyArray<AttemptAclState | null>> {
    const states: Array<AttemptAclState | null> = [];
    for (const item of items) states.push(await this.verify(item.target, item.capabilitySid, item.isDirectory));
    return states;
  }

  async tree(root: string, _sid: string, mode: "allow" | "deny"): Promise<WalkCounts | null> {
    this.calls.push(`tree-${mode}:${path.basename(root)}`);
    if (this.walkFailuresRemaining > 0) {
      this.walkFailuresRemaining -= 1;
      throw new Error("simulated crash during walk");
    }
    if (mode === "deny") {
      this.denied.add(root);
      this.missingMarks.delete(root);
    }
    return { applied: 1, skippedReparse: 0 };
  }

  /** Simulates an ACL that a later actor removed. */
  removeMark(target: string): void {
    this.denied.delete(target);
    this.missingMarks.add(target);
  }

}

const roots: string[] = [];

function tempRoot(name: string): string {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), `ef-attempt-${name}-`));
  roots.push(base);
  return base;
}

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 120 });
});

/** A fill that behaves like `git worktree add`: writes a `.git` pointer file and some tracked files. */
function gitPointerFill(options: { kind?: "file" | "dir" } = {}): {
  fill: CheckoutAttemptFolderRequest["fill"];
  calls: string[];
} {
  const calls: string[] = [];
  return {
    calls,
    fill: async (worktree: string) => {
      calls.push(worktree);
      if ((options.kind ?? "file") === "file") {
        fs.writeFileSync(path.join(worktree, ".git"), "gitdir: /repo/.git/worktrees/x\n");
      } else {
        fs.mkdirSync(path.join(worktree, ".git"));
        fs.writeFileSync(path.join(worktree, ".git", "HEAD"), "ref: refs/heads/main\n");
      }
      fs.mkdirSync(path.join(worktree, "src"));
      fs.writeFileSync(path.join(worktree, "src", "index.ts"), "export const x = 1;\n");
    },
  };
}

describe("checkoutAttemptFolder", () => {
  it("prepares an empty folder, fills it once, marks .git and creates node_modules before returning", async () => {
    const root = path.join(tempRoot("fresh"), "attempts");
    const acl = new RecordingAclDouble();
    const { fill, calls } = gitPointerFill();
    const sealed = await checkoutAttemptFolder({ attemptRoot: root, attemptId: "attempt-1", fill, acl });
    expect(sealed.outcome).toBe("created");
    expect(sealed.aclEnforced).toBe(true);
    expect(sealed.capabilitySid).toMatch(/^S-1-5-21-/);
    expect(calls).toEqual([sealed.worktreePath]);
    expect(fs.existsSync(path.join(root, ".ef-harness-attempt-root"))).toBe(true);
    expect(fs.statSync(path.join(sealed.worktreePath, ".git")).isFile()).toBe(true);
    expect(fs.statSync(path.join(sealed.worktreePath, "node_modules")).isDirectory()).toBe(true);
    expect(acl.calls.indexOf("prepare:attempt-1")).toBeLessThan(acl.calls.indexOf("protect:.git"));
    expect(acl.protects).toContainEqual({ target: path.join(sealed.worktreePath, ".git"), isDirectory: false });
    expect(acl.protects).toContainEqual({ target: path.join(sealed.worktreePath, "node_modules"), isDirectory: true });
    expect(fs.existsSync(sealed.markerPath)).toBe(true);
    expect(fs.existsSync(path.join(sealed.worktreePath, ".ef-harness-tierc.json"))).toBe(false);
  });

  it("seals a pool tree that already carries the Medium label without a second protect walk", async () => {
    const root = path.join(tempRoot("pooled"), "attempts");
    const acl = new RecordingAclDouble();
    const pointer = gitPointerFill();
    const fill: CheckoutAttemptFolderRequest["fill"] = async (worktree) => {
      await pointer.fill(worktree);
      fs.mkdirSync(path.join(worktree, "node_modules", "dep"), { recursive: true });
      fs.writeFileSync(path.join(worktree, "node_modules", "dep", "index.js"), "module.exports = 1;\n");
      // The pool labels the tree at refill, before the attach. The double records the same label here.
      await acl.protectPool(path.join(worktree, "node_modules"));
    };
    const sealed = await checkoutAttemptFolder({ attemptRoot: root, attemptId: "attempt-pooled", fill, acl });
    expect(sealed.outcome).toBe("created");
    expect(acl.calls).toContain("protect-pool:node_modules");
    expect(acl.protects).not.toContainEqual({ target: path.join(sealed.worktreePath, "node_modules"), isDirectory: true });
  });

  it("protects a populated node_modules that carries no Medium label, on the slow path", async () => {
    const root = path.join(tempRoot("unlabelled"), "attempts");
    const acl = new RecordingAclDouble();
    const pointer = gitPointerFill();
    const fill: CheckoutAttemptFolderRequest["fill"] = async (worktree) => {
      await pointer.fill(worktree);
      fs.mkdirSync(path.join(worktree, "node_modules", "dep"), { recursive: true });
      fs.writeFileSync(path.join(worktree, "node_modules", "dep", "index.js"), "module.exports = 1;\n");
    };
    const sealed = await checkoutAttemptFolder({ attemptRoot: root, attemptId: "attempt-unlabelled", fill, acl });
    expect(sealed.outcome).toBe("created");
    expect(acl.protects).toContainEqual({ target: path.join(sealed.worktreePath, "node_modules"), isDirectory: true });
  });

  it("never pre-creates a .git directory: fill finds the folder empty and the pointer is protected as a file", async () => {
    const root = path.join(tempRoot("ptr"), "attempts");
    const seenAtFill: string[] = [];
    const sealed = await checkoutAttemptFolder({
      attemptRoot: root,
      attemptId: "attempt-ptr",
      acl: new RecordingAclDouble(),
      fill: async (worktree) => {
        seenAtFill.push(...fs.readdirSync(worktree));
        fs.writeFileSync(path.join(worktree, ".git"), "gitdir: x\n");
      },
    });
    expect(seenAtFill).toEqual([]);
    expect(fs.lstatSync(path.join(sealed.worktreePath, ".git")).isFile()).toBe(true);
  });

  it("protects a .git DIRECTORY when the fill produced one, and treats it as a directory", async () => {
    const root = path.join(tempRoot("gitdir"), "attempts");
    const acl = new RecordingAclDouble();
    const sealed = await checkoutAttemptFolder({ attemptRoot: root, attemptId: "gitdir-1", acl, ...gitPointerFill({ kind: "dir" }) });
    expect(acl.protects).toContainEqual({ target: path.join(sealed.worktreePath, ".git"), isDirectory: true });
  });

  it("reuses a sealed attempt on a second call without refilling", async () => {
    const root = path.join(tempRoot("reuse"), "attempts");
    const acl = new RecordingAclDouble();
    const { fill, calls } = gitPointerFill();
    await checkoutAttemptFolder({ attemptRoot: root, attemptId: "again", fill, acl });
    const second = await checkoutAttemptFolder({ attemptRoot: root, attemptId: "again", fill, acl });
    expect(second.outcome).toBe("reused");
    expect(calls).toHaveLength(1);
  });

  it("refuses a root that exists without the app sentinel, before any mark or fill", async () => {
    const base = tempRoot("foreign");
    const acl = new RecordingAclDouble();
    const { fill, calls } = gitPointerFill();
    await expect(checkoutAttemptFolder({ attemptRoot: base, attemptId: "x1", fill, acl })).rejects.toBeInstanceOf(
      AttemptRootForeignError,
    );
    expect(calls).toEqual([]);
    expect(acl.calls).toEqual([]);
    expect(fs.readdirSync(base)).toEqual([]);
  });

  it("refuses a non-empty folder without the explicit opt-in, with a typed error and no fill", async () => {
    const root = path.join(tempRoot("nonempty"), "attempts");
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, ".ef-harness-attempt-root"), "sentinel\n");
    const worktree = path.join(root, "busy");
    fs.mkdirSync(worktree);
    fs.writeFileSync(path.join(worktree, "already.txt"), "user content\n");
    const acl = new RecordingAclDouble();
    const { fill, calls } = gitPointerFill();
    await expect(checkoutAttemptFolder({ attemptRoot: root, attemptId: "busy", fill, acl })).rejects.toBeInstanceOf(
      WorktreeNotEmptyError,
    );
    expect(calls).toEqual([]);
    expect(acl.calls).toEqual([]);
    expect(fs.readFileSync(path.join(worktree, "already.txt"), "utf8")).toBe("user content\n");
  });

  it("walks an existing non-empty folder only with the opt-in and writes the sealed marker after the walk", async () => {
    const root = path.join(tempRoot("adopt"), "attempts");
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, ".ef-harness-attempt-root"), "sentinel\n");
    const worktree = path.join(root, "adopt-1");
    fs.mkdirSync(worktree);
    fs.writeFileSync(path.join(worktree, "existing.txt"), "x");
    const acl = new RecordingAclDouble();
    const sealed = await checkoutAttemptFolder({
      attemptRoot: root,
      attemptId: "adopt-1",
      acl,
      adoptNonEmpty: true,
      fill: async () => {
        throw new Error("adopt must not refill");
      },
    });
    expect(sealed.outcome).toBe("adopted");
    expect(sealed.walked).toEqual({ applied: 1, skippedReparse: 0 });
    expect(acl.calls).toContain("tree-allow:adopt-1");
    expect(acl.calls).toContain("tree-deny:node_modules");
    expect(fs.existsSync(sealed.markerPath)).toBe(true);
  });

  it("re-walks when a walk crashed (no marker is trusted): the second opt-in attempt completes the walk", async () => {
    const root = path.join(tempRoot("rewalk"), "attempts");
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, ".ef-harness-attempt-root"), "sentinel\n");
    const worktree = path.join(root, "half");
    fs.mkdirSync(worktree);
    fs.writeFileSync(path.join(worktree, "a.txt"), "x");
    const acl = new RecordingAclDouble();
    acl.walkFailuresRemaining = 1;
    await expect(
      checkoutAttemptFolder({ attemptRoot: root, attemptId: "half", acl, adoptNonEmpty: true, fill: async () => undefined }),
    ).rejects.toThrow("simulated crash during walk");
    expect(fs.existsSync(path.join(root, "half.attempt.json"))).toBe(false);
    const sealed = await checkoutAttemptFolder({
      attemptRoot: root,
      attemptId: "half",
      acl,
      adoptNonEmpty: true,
      fill: async () => undefined,
    });
    expect(sealed.outcome).toBe("adopted");
    expect(acl.calls.filter((call) => call === "tree-allow:half")).toHaveLength(2);
  });

  it("clears a half-finished fill left by a crash after prepare and fills again from empty", async () => {
    const root = path.join(tempRoot("crash"), "attempts");
    const acl = new RecordingAclDouble();
    const attempt = attemptLayout(root, "crashy");
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, ".ef-harness-attempt-root"), "sentinel\n");
    fs.mkdirSync(attempt.worktreePath);
    fs.writeFileSync(path.join(attempt.worktreePath, "partial.txt"), "half a checkout");
    fs.writeFileSync(
      attempt.markerPath,
      JSON.stringify({ v: 1, attemptId: "crashy", state: "prepared", enforced: true, capabilitySid: "S-1-5-21-1-2-3-9", gitPointer: true, updatedAt: "x" }),
    );
    const { fill, calls } = gitPointerFill();
    const sealed = await checkoutAttemptFolder({ attemptRoot: root, attemptId: "crashy", fill, acl });
    expect(sealed.outcome).toBe("created");
    expect(calls).toHaveLength(1);
    expect(fs.existsSync(path.join(attempt.worktreePath, "partial.txt"))).toBe(false);
  });

  it("treats an unreadable marker as absent and rebuilds an empty folder", async () => {
    const root = path.join(tempRoot("corrupt"), "attempts");
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, ".ef-harness-attempt-root"), "sentinel\n");
    fs.writeFileSync(path.join(root, "corrupt.attempt.json"), "{not json");
    const sealed = await checkoutAttemptFolder({
      attemptRoot: root,
      attemptId: "corrupt",
      acl: new RecordingAclDouble(),
      ...gitPointerFill(),
    });
    expect(sealed.outcome).toBe("created");
  });

  it("reports drift when a sealed mark is gone, and repairs only with the opt-in", async () => {
    const root = path.join(tempRoot("drift"), "attempts");
    const acl = new RecordingAclDouble();
    const sealed = await checkoutAttemptFolder({ attemptRoot: root, attemptId: "drift", acl, ...gitPointerFill() });
    acl.removeMark(path.join(sealed.worktreePath, "node_modules"));
    await expect(
      checkoutAttemptFolder({ attemptRoot: root, attemptId: "drift", acl, ...gitPointerFill() }),
    ).rejects.toBeInstanceOf(AttemptFolderAclDriftError);
    const repaired = await checkoutAttemptFolder({
      attemptRoot: root,
      attemptId: "drift",
      acl,
      adoptNonEmpty: true,
      fill: async () => undefined,
    });
    expect(repaired.outcome).toBe("repaired");
  });

  it("requires the right deny flavour on each object: the root needs DELETE_CHILD, .git and node_modules need DELETE", async () => {
    const acl = new RecordingAclDouble();
    // Root: the DELETE_CHILD deny is gone and a plain DELETE deny is put in its place. A union check would still pass.
    const rootA = path.join(tempRoot("split-root"), "attempts");
    const first = await checkoutAttemptFolder({ attemptRoot: rootA, attemptId: "split", acl, ...gitPointerFill() });
    acl.removeUserDenyDeleteChild(first.worktreePath);
    acl.addUserDenyDelete(first.worktreePath);
    await expect(
      checkoutAttemptFolder({ attemptRoot: rootA, attemptId: "split", acl, ...gitPointerFill() }),
    ).rejects.toBeInstanceOf(AttemptFolderAclDriftError);

    // .git: the DELETE deny is gone and a DELETE_CHILD deny is put in its place.
    const rootB = path.join(tempRoot("split-git"), "attempts");
    const second = await checkoutAttemptFolder({ attemptRoot: rootB, attemptId: "split", acl, ...gitPointerFill() });
    const pointer = path.join(second.worktreePath, ".git");
    acl.removeUserDenyDelete(pointer);
    acl.addUserDenyDeleteChild(pointer);
    await expect(
      checkoutAttemptFolder({ attemptRoot: rootB, attemptId: "split", acl, ...gitPointerFill() }),
    ).rejects.toBeInstanceOf(AttemptFolderAclDriftError);

    // node_modules: the same wrong-flavour swap.
    const rootC = path.join(tempRoot("split-modules"), "attempts");
    const third = await checkoutAttemptFolder({ attemptRoot: rootC, attemptId: "split", acl, ...gitPointerFill() });
    const modules = path.join(third.worktreePath, "node_modules");
    acl.removeUserDenyDelete(modules);
    acl.addUserDenyDeleteChild(modules);
    await expect(
      checkoutAttemptFolder({ attemptRoot: rootC, attemptId: "split", acl, ...gitPointerFill() }),
    ).rejects.toBeInstanceOf(AttemptFolderAclDriftError);
  });

  it("releases only real directories on disposal: a node_modules link is never passed to the broker", async () => {
    const root = path.join(tempRoot("release-lstat"), "attempts");
    const outside = tempRoot("release-lstat-outside");
    const released: Array<{ target: string; isDirectory: boolean }> = [];
    const acl = new RecordingAclDouble();
    const baseRelease = acl.releaseSync.bind(acl);
    acl.releaseSync = (targets) => {
      released.push(...targets);
      baseRelease(targets);
    };
    const sealed = await checkoutAttemptFolder({ attemptRoot: root, attemptId: "lstat-1", acl, ...gitPointerFill() });
    const modules = path.join(sealed.worktreePath, "node_modules");
    fs.rmSync(modules, { recursive: true, force: true });
    fs.symlinkSync(outside, modules, process.platform === "win32" ? "junction" : "dir");
    disposeAttemptFolder(attemptLayout(root, "lstat-1"), acl);
    expect(released.some((entry) => entry.target === modules)).toBe(false);
    expect(released.some((entry) => entry.target === sealed.worktreePath && entry.isDirectory === true)).toBe(true);
    expect(fs.existsSync(outside)).toBe(true);
    expect(fs.existsSync(sealed.worktreePath)).toBe(false);
  });

  it("createTierCAttemptFolderAcl.releaseSync throws when any per-object result in the batch fails", () => {
    // A named test double of the broker: the batch reports one failed object (the .git pointer).
    const batchDouble = {
      releaseSync: () => ({ ok: true, results: [{ ok: true }, { ok: false, error: "access denied on .git" }] }),
    } as unknown as Parameters<typeof createTierCAttemptFolderAcl>[0];
    const acl = createTierCAttemptFolderAcl(batchDouble);
    expect(() =>
      acl.releaseSync([
        { target: "C:\\worktree", isDirectory: true },
        { target: "C:\\worktree\\.git", isDirectory: false },
      ]),
    ).toThrow("access denied on .git");
  });

  it("refuses to seal when the fill left no .git pointer, and leaves the prepared marker (never sealed)", async () => {
    const root = path.join(tempRoot("nofill"), "attempts");
    await expect(
      checkoutAttemptFolder({
        attemptRoot: root,
        attemptId: "nofill",
        acl: new RecordingAclDouble(),
        fill: async () => undefined,
      }),
    ).rejects.toBeInstanceOf(AttemptFolderFillError);
    const marker = JSON.parse(fs.readFileSync(path.join(root, "nofill.attempt.json"), "utf8")) as { state: string };
    expect(marker.state).toBe("prepared");
  });

  it("refuses a pre-existing node_modules that is a file, not a directory", async () => {
    const root = path.join(tempRoot("nmfile"), "attempts");
    await expect(
      checkoutAttemptFolder({
        attemptRoot: root,
        attemptId: "nmfile",
        acl: new RecordingAclDouble(),
        fill: async (worktree) => {
          fs.writeFileSync(path.join(worktree, ".git"), "gitdir: x\n");
          fs.writeFileSync(path.join(worktree, "node_modules"), "not a folder");
        },
      }),
    ).rejects.toBeInstanceOf(AttemptFolderFillError);
  });

  it("refuses a .git that is a directory junction (a link is never marked through)", async () => {
    const root = path.join(tempRoot("link"), "attempts");
    const outside = tempRoot("link-target");
    await expect(
      checkoutAttemptFolder({
        attemptRoot: root,
        attemptId: "link",
        acl: new RecordingAclDouble(),
        fill: async (worktree) => {
          fs.symlinkSync(outside, path.join(worktree, ".git"), process.platform === "win32" ? "junction" : "dir");
        },
      }),
    ).rejects.toBeInstanceOf(AttemptFolderLinkRefusedError);
  });

  it("rejects unsafe attempt ids before touching the disk", async () => {
    const root = path.join(tempRoot("ids"), "attempts");
    for (const id of ["", "../escape", "a/b", "x.tmp", "has space", "dot.id", "-leading"]) {
      await expect(
        checkoutAttemptFolder({ attemptRoot: root, attemptId: id, acl: new RecordingAclDouble(), ...gitPointerFill() }),
      ).rejects.toBeInstanceOf(AttemptFolderInvalidIdError);
    }
    expect(fs.existsSync(root)).toBe(false);
  });

  it("serialises two concurrent prepares of the same folder: one creates, the other reuses, fill runs once", async () => {
    const root = path.join(tempRoot("race"), "attempts");
    const acl = new RecordingAclDouble();
    const { fill, calls } = gitPointerFill();
    const [a, b] = await Promise.all([
      checkoutAttemptFolder({ attemptRoot: root, attemptId: "race", fill, acl }),
      checkoutAttemptFolder({ attemptRoot: root, attemptId: "race", fill, acl }),
    ]);
    expect([a.outcome, b.outcome].sort()).toEqual(["created", "reused"]);
    expect(calls).toHaveLength(1);
  });

  it("breaks a lock left by a crashed process once it is stale", async () => {
    const root = path.join(tempRoot("stale"), "attempts");
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, ".ef-harness-attempt-root"), "sentinel\n");
    const lock = path.join(root, "stale.attempt.lock");
    fs.writeFileSync(lock, "99999\n");
    const old = new Date(Date.now() - 20 * 60 * 1000);
    fs.utimesSync(lock, old, old);
    const sealed = await checkoutAttemptFolder({ attemptRoot: root, attemptId: "stale", acl: new RecordingAclDouble(), ...gitPointerFill() });
    expect(sealed.outcome).toBe("created");
    expect(fs.existsSync(lock)).toBe(false);
  });

  it("reports a busy typed error when a fresh lock is held elsewhere", async () => {
    const root = path.join(tempRoot("busy-lock"), "attempts");
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, ".ef-harness-attempt-root"), "sentinel\n");
    fs.writeFileSync(path.join(root, "held.attempt.lock"), "1\n");
    // The busy check waits out a fresh lock before it gives up. Fake time lets that wait pass at once.
    const clock = useTestClock();
    const pending = checkoutAttemptFolder({ attemptRoot: root, attemptId: "held", acl: new RecordingAclDouble(), ...gitPointerFill() });
    const outcome = expect(pending).rejects.toBeInstanceOf(AttemptFolderBusyError);
    await clock.advance(120_000);
    await outcome;
  });

  it("works under roots whose paths contain spaces and non-ASCII characters", async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "ef attempt ünï-"));
    roots.push(base);
    const root = path.join(base, "attempts ñ");
    const sealed = await checkoutAttemptFolder({ attemptRoot: root, attemptId: "unicode-1", acl: new RecordingAclDouble(), ...gitPointerFill() });
    expect(sealed.worktreePath.startsWith(root)).toBe(true);
    expect(fs.existsSync(path.join(sealed.worktreePath, "src", "index.ts"))).toBe(true);
  });

  it("disposes the worktree, temp folder, marker and lock together", async () => {
    const root = path.join(tempRoot("dispose"), "attempts");
    // Pass the same recording double to dispose. Without it, dispose falls back to the real Windows ACL (a process per call).
    const acl = new RecordingAclDouble();
    const sealed = await checkoutAttemptFolder({ attemptRoot: root, attemptId: "gone", acl, ...gitPointerFill() });
    disposeAttemptFolder(attemptLayout(root, "gone"), acl);
    expect(fs.existsSync(sealed.worktreePath)).toBe(false);
    expect(fs.existsSync(sealed.tempPath)).toBe(false);
    expect(fs.existsSync(sealed.markerPath)).toBe(false);
  });

  it("on hosts without a Tier C ACL the explicit no-op port seals the folder and claims no enforcement", async () => {
    const root = path.join(tempRoot("noop"), "attempts");
    const sealed = await checkoutAttemptFolder({
      attemptRoot: root,
      attemptId: "noop-1",
      acl: NOOP_ATTEMPT_FOLDER_ACL,
      ...gitPointerFill(),
    });
    expect(sealed.aclEnforced).toBe(false);
    expect(sealed.capabilitySid).toBeNull();
    expect(fs.statSync(path.join(sealed.worktreePath, "node_modules")).isDirectory()).toBe(true);
    const again = await checkoutAttemptFolder({ attemptRoot: root, attemptId: "noop-1", acl: NOOP_ATTEMPT_FOLDER_ACL, ...gitPointerFill() });
    expect(again.outcome).toBe("reused");
  });
});
