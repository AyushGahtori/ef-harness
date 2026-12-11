// covers: AREA-RUNTIME — visible conpty gemini login
import { describe, expect, it } from "vitest";
import { GeminiOptInRequiredError, isUserGeminiPath } from "../../src/gemini-cli/index.js";
import { nodeProcessSpawner, type ProcessSpawner } from "../../src/gemini-cli/process-util.js";
import { GeminiVisibleConPtyLoginHelper } from "../../src/gemini-cli/index.js";
import { acceptDefaultNotice, fakeGeminiPath, makeHarness, makeWorktree, removeWorktree } from "./support.js";
import { settle } from "../support/wait.js";

describe("visible ConPTY Gemini login", () => {
  it("shows the interactive login and cancels the process tree", async () => {
    const harness = makeHarness();
    const worktree = makeWorktree();
    const windowsHide: boolean[] = [];
    const spawner: ProcessSpawner = (request) => {
      windowsHide.push(request.windowsHide);
      return nodeProcessSpawner(request);
    };
    acceptDefaultNotice(harness.gate);
    const helper = new GeminiVisibleConPtyLoginHelper(harness.gate, worktree, {
      command: process.execPath,
      argsPrefix: [fakeGeminiPath],
      loginArgs: ["--login"],
      guard: harness.guard,
      spawner,
    });
    let session: Awaited<ReturnType<typeof helper.open>> | undefined;
    try {
      session = await helper.open();
      expect(session.visible).toBe(true);
      expect(session.pane).toBe("settings-connections");
      expect(session.windowsHide).toBe(false);
      expect(windowsHide[0]).toBe(false);
      expect(session.pid).not.toBeNull();
      const deadline = Date.now() + 3_000;
      // Wait for both banner lines: the isolated home arrives on the second line, after the first.
      while (
        !(session.output().includes("Sign in with Google") && session.output().includes(session.geminiCliHome)) &&
        Date.now() < deadline
      ) {
        await settle(20);
      }
      expect(session.output()).toContain("Sign in with Google");
      expect(session.output()).toContain(session.geminiCliHome);
      expect(isUserGeminiPath(session.geminiCliHome)).toBe(false);
      await session.cancel();
      const exitDeadline = Date.now() + 3_000;
      while (!session.exited() && Date.now() < exitDeadline) {
        await settle(20);
      }
      expect(session.exited()).toBe(true);
      // The worktree is the ConPTY child working directory. Windows keeps it locked until the root process is gone,
      // so the cleanup waits for that instead of racing the directory removal.
      expect(await waitForPidGone(session.pid, 10_000)).toBe(true);
      const verified = await helper.verifyAuthStatus();
      expect(verified.method).toBe("acp_initialize");
      expect(verified.readsCredentialDirectory).toBe(false);
      expect(verified.ok).toBe(true);
      expect(windowsHide.some((hidden) => hidden === true)).toBe(true);
    } finally {
      // A failed assertion must not leave the login child running in the worktree: cancel it before the removal.
      if (session && !session.exited()) await session.cancel();
      await removeWorktree(worktree);
    }
  }, 30_000);

  it("does not open a terminal before opt-in", async () => {
    const harness = makeHarness();
    const worktree = makeWorktree();
    const helper = new GeminiVisibleConPtyLoginHelper(harness.gate, worktree, {
      command: process.execPath,
      argsPrefix: [fakeGeminiPath],
      loginArgs: ["--login"],
      guard: harness.guard,
    });
    try {
      await expect(helper.open()).rejects.toBeInstanceOf(GeminiOptInRequiredError);
    } finally {
      await removeWorktree(worktree);
    }
  });
});

async function waitForPidGone(pid: number | null, timeoutMs: number): Promise<boolean> {
  if (pid === null) return true;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") return true;
    }
    await settle(50);
  }
  return false;
}
