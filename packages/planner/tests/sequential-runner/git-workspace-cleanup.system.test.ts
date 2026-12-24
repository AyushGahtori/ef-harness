// covers: AREA-WORKTREE — removes an attempt slot named by a relative path, and dispose removes orphan attempt folders git no longer lis
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { attemptLayout, checkoutAttemptFolder } from "@ef-harness/sandbox";
import { lab, type Lab } from "./helpers.js";

/*
 * Real git and the real sandbox helper. On Windows the attempt folders carry the Tier C marks, so disposal must
 * release them before it removes anything. The assertions are about what is left on disk afterwards.
 */
describe("GitWorkspace attempt cleanup (real git, real attempt folders)", () => {
  let current: Lab | null = null;

  afterEach(() => {
    current?.cleanup();
    current = null;
  });

  it(
    "removes an attempt slot named by a relative path, and dispose removes orphan attempt folders git no longer lists",
    async () => {
      const l = lab();
      current = l;

      const slot = await l.git.checkout("harness/integration", "slot-relative");
      expect(fs.existsSync(slot)).toBe(true);
      l.git.removeSlot(path.relative(process.cwd(), slot));
      expect(fs.existsSync(slot)).toBe(false);

      // An attempt folder that git does not list (for example after a crash): a sealed worktree with a pointer file.
      const attemptsRoot = path.join(l.git.slotRoot, "attempts");
      const orphan = await checkoutAttemptFolder({
        attemptRoot: attemptsRoot,
        attemptId: "orphan-1",
        fill: async (worktree) => {
          fs.writeFileSync(path.join(worktree, ".git"), "gitdir: /nowhere/orphan\n");
        },
      });
      expect(fs.existsSync(orphan.worktreePath)).toBe(true);

      // A marker left with no worktree at all (a crash mid-prepare): the suffix is stripped and the id is disposed.
      fs.writeFileSync(path.join(attemptsRoot, "stale-1.attempt.json"), "{}\n");

      l.git.dispose();
      expect(fs.existsSync(attemptLayout(attemptsRoot, "orphan-1").worktreePath)).toBe(false);
      expect(fs.existsSync(attemptLayout(attemptsRoot, "orphan-1").markerPath)).toBe(false);
      expect(fs.existsSync(path.join(attemptsRoot, "stale-1.attempt.json"))).toBe(false);
      expect(fs.existsSync(l.git.slotRoot)).toBe(false);
    }
  );

  it(
    "removeSlot takes an attempt tree off the checkout path at once, and a detached process deletes it",
    async () => {
      const l = lab();
      current = l;

      const slot = await l.git.checkout("harness/integration", "slot-detached");
      expect(fs.existsSync(slot)).toBe(true);
      l.git.removeSlot(slot);
      expect(fs.existsSync(slot)).toBe(false);

      // The renamed tree is deleted by the detached process, not by the caller. Wait for it to go.
      const trashRoot = `${l.git.slotRoot}-removing`;
      const deadline = Date.now() + 90_000;
      while (fs.existsSync(trashRoot) && fs.readdirSync(trashRoot).length > 0 && Date.now() < deadline) {
        await new Promise((resolve) => setImmediate(resolve));
      }
      expect(fs.existsSync(trashRoot) ? fs.readdirSync(trashRoot) : []).toEqual([]);
    }
  );

  it(
    "a startup sweep hands leftover removing trees to a detached process, and leaves links and other slot roots alone",
    async () => {
      const l = lab();
      current = l;
      const trashRoot = `${l.git.slotRoot}-removing`;

      // A tree a crashed run renamed out of its slot and never deleted.
      const leftover = path.join(trashRoot, "0123456789ab");
      fs.mkdirSync(path.join(leftover, "src"), { recursive: true });
      fs.writeFileSync(path.join(leftover, "src", "a.txt"), "left behind\n");

      // A junction in the same folder points at a folder outside the slot root. The sweep must neither walk nor delete it.
      const outside = path.join(l.root, "outside");
      fs.mkdirSync(outside, { recursive: true });
      fs.writeFileSync(path.join(outside, "keep.txt"), "outside\n");
      const junction = path.join(trashRoot, "fedcba987654");
      fs.symlinkSync(outside, junction, "junction");

      // Another project's removing folder, beside a different slot root. This instance does not own it.
      const foreign = path.join(l.root, "other-slots-removing", "0123456789ab");
      fs.mkdirSync(foreign, { recursive: true });

      expect(l.git.sweepLeftoverRemovals()).toBe(1);

      const deadline = Date.now() + 90_000;
      while (fs.existsSync(leftover) && Date.now() < deadline) {
        await new Promise((resolve) => setImmediate(resolve));
      }
      expect(fs.existsSync(leftover)).toBe(false);
      expect(fs.readFileSync(path.join(outside, "keep.txt"), "utf8")).toBe("outside\n");
      expect(fs.existsSync(foreign)).toBe(true);

      // The junction is not this sweep's to remove. Drop it so the lab cleanup does not meet a link.
      if (process.platform === "win32") fs.rmdirSync(junction);
      else fs.unlinkSync(junction);
    }
  );
});
