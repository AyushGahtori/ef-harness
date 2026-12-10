// covers: AREA-EXEC — release: worktree isolation host command sandbox
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createCheckSandbox } from "../../src/execution/acceptance-checks.js";
import { openEnforcingSelector } from "../../src/execution/host-sandbox.js";

/*
 * A build on this host is never held for lack of Tier A, B, or D. This runs a real command in a worktree whose path has
 * spaces, through the same selector and check sandbox the build coordinator uses. It asserts the outcome only, so it
 * passes on any host: with a hardening tier, with only the Tier C guard, or with neither.
 */
describe("build isolation on this host", () => {
  const roots: string[] = [];

  afterEach(() => {
    for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
  });

  it("runs a command in its worktree and is not held, with the verdict stating what is protected", async () => {
    const choice = await openEnforcingSelector();
    expect(choice.verdict).not.toHaveProperty("held");
    expect(choice.verdict.isolation).toBe("worktree");
    expect(choice.verdict.note).toContain("Not protected:");

    const root = fs.mkdtempSync(path.join(os.tmpdir(), "efh-host-iso-"));
    roots.push(root);
    const worktree = path.join(root, "agent worktree");
    const temp = path.join(root, "agent temp");
    fs.mkdirSync(path.join(worktree, "node_modules"), { recursive: true });
    fs.mkdirSync(temp, { recursive: true });
    const script = path.join(worktree, "ok.js");
    fs.writeFileSync(script, "require('node:fs').writeFileSync('ran.txt', 'yes');\n");

    const sandbox = createCheckSandbox({
      dataDir: root,
      projectId: "host-iso",
      isolation: choice.selector,
      tierProvider: choice.provider,
    });
    try {
      const result = await sandbox.engine.executeSandboxedCommand({
        attemptId: "host-iso-attempt",
        worktreePath: worktree,
        attemptTempDir: temp,
        command: [process.execPath, script],
      });

      expect(result.exitCode).toBe(0);
      expect(result.terminationReason).toBe("completed");
      expect(fs.readFileSync(path.join(worktree, "ran.txt"), "utf8")).toBe("yes");
    } finally {
      sandbox.engine.close();
    }
  });
});
