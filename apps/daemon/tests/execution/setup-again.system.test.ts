// covers: AREA-EXEC — records restored from before the build: the setup that already ran does not block the next build
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { openProjectStateDb } from "@ef-harness/db/state-db/project-state-db.js";
import { Phase0StateStore } from "@ef-harness/planner";
import { tempDir } from "@ef-harness/test-kit/temp.js";
import type { ActiveProjectRuntime } from "../../src/bootstrap/project-runtime.js";
import type { BuildCoordinator } from "../../src/execution/build-coordinator.js";
import { runPhase0IfNeeded } from "../../src/execution/build-coordinator-loop.js";
import { execGit } from "../../src/execution/git-exec.js";

async function git(cwd: string, args: string[]): Promise<string> {
  const out = await execGit(["-c", "user.name=t", "-c", "user.email=t@t.invalid", ...args], { cwd });
  if (out.status !== 0) throw new Error(out.stderr);
  return out.stdout.trim();
}

describe("setup after a restore", () => {
  it("passes without running again although the branch moved on since its receipt", async () => {
    const root = tempDir("ef-setup-again");
    const workspaceDir = path.join(root, "work");
    const dataDir = path.join(root, "data");
    fs.mkdirSync(workspaceDir, { recursive: true });
    await git(workspaceDir, ["init", "-b", "main"]);
    await git(workspaceDir, ["commit", "--allow-empty", "-m", "setup"]);
    const certified = await git(workspaceDir, ["rev-parse", "HEAD"]);
    await git(workspaceDir, ["commit", "--allow-empty", "-m", "chore: project setup"]);
    await git(workspaceDir, ["branch", "harness/integration"]);
    const projectId = `again-${String(process.pid)}`;
    const store = Phase0StateStore.open(path.join(dataDir, "phase0-state.json"));
    for (let index = 1; index <= 8; index += 1) {
      store.mark(projectId, { taskId: `P0.${String(index)}`, status: "done", integrationSha: certified, unmergedSha: null, attempt: 1, worktreePath: null, branch: null }, 1);
    }
    store.saveReceipt({ projectId, status: "PASS", integrationSha: certified, wave1Unlocked: true, recordedAt: 1 } as never);
    store.close();
    const stateDb = openProjectStateDb({ projectId, rootDir: path.join(root, "records"), appVersion: "0.0.0" });
    try {
      const events: string[] = [];
      const self = {
        sandboxChoice: { tier: "none", verdict: { tier: "none", guard: "none" }, selector: {} },
        emit: (items: { type: string }[]) => void events.push(...items.map((item) => item.type)),
        now: Date.now,
      } as unknown as BuildCoordinator;
      const runtime = { projectId, workspaceDir, stateDb, stateDbPath: path.join(dataDir, "state.db"), title: "T" } as unknown as ActiveProjectRuntime;

      const result = await runPhase0IfNeeded(self, runtime, { projectKind: "web_saas" } as never);

      expect(result?.status).toBe("gate0_pass");
      expect(stateDb.getMeta("phase0_gate0_status")).toBe("gate0_pass");
      expect(events).toContain("build.phase0");
    } finally {
      stateDb.close();
    }
  });
});
