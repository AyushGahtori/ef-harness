// covers: AREA-WORKTREE — two agents edit the same file in their own worktrees; the edits stay independent until merge
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { lab, type Lab } from "./helpers.js";

/*
 * Real git and the real attempt folders: one worktree per coding agent (the Head's task model). Two agents edit the same
 * file in parallel; their edits stay independent until the merge queue integrates them, and the second conflicting
 * branch is refused at merge rather than overwriting the first.
 */

describe("parallel worktrees (system core)", () => {
  let current: Lab | null = null;
  const extraRoots: string[] = [];

  afterEach(() => {
    current?.cleanup();
    current = null;
    for (const root of extraRoots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
  });
  it("two agents edit the same file in their own worktrees; the edits stay independent until merge", async () => {
    const l = lab();
    current = l;
    const base = l.git.head("harness/integration");

    const agentA = await l.git.checkout(base, "wt-task-a-attempt1");
    const agentB = await l.git.checkout(base, "wt-task-b-attempt1");
    expect(agentA).not.toBe(agentB);

    fs.writeFileSync(path.join(agentA, "shared.txt"), "from A\n");
    fs.writeFileSync(path.join(agentB, "shared.txt"), "from B\n");
    const shaA = l.git.commitAll(agentA, "task a");
    const shaB = l.git.commitAll(agentB, "task b");
    expect(shaA).not.toBeNull();
    expect(shaB).not.toBeNull();

    // Independent until merge: each agent still reads its own content, and the integration branch is untouched.
    expect(fs.readFileSync(path.join(agentA, "shared.txt"), "utf8")).toBe("from A\n");
    expect(fs.readFileSync(path.join(agentB, "shared.txt"), "utf8")).toBe("from B\n");
    expect(l.git.head("harness/integration")).toBe(base);
    expect(fs.existsSync(path.join(l.repo, "shared.txt"))).toBe(false);

    // Merge queue: the first branch lands cleanly, the second conflicts on the same file and is refused.
    l.git.branch("harness/task/a", shaA as string);
    l.git.branch("harness/task/b", shaB as string);
    const first = l.git.mergeIntoIntegration("harness/task/a");
    expect(first.ok).toBe(true);
    const second = l.git.mergeIntoIntegration("harness/task/b");
    expect(second.ok).toBe(false);
    if (first.ok) expect(l.git.head("harness/integration")).toBe(first.sha);
  }, 20_000);

});
