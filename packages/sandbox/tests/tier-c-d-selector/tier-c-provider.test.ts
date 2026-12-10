import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { useTestClock } from "@ef-harness/test-kit";
import { afterEach, describe, expect, it } from "vitest";
import { createSyntheticCapabilitySid } from "../../src/tier-c-d-selector/capability-sid.js";
import type { TierCBrokerApi } from "../../src/tier-c-d-selector/tier-c-broker.js";
import { TierCRestrictedTokenProvider } from "../../src/tier-c-d-selector/tier-c-provider.js";

/*
 * Unit tests with named doubles: the broker and the job manager are test doubles here, so the provider's own
 * sequencing (job close, control directives, abort) is checked on every host. The real broker and real job objects
 * are exercised by tier-c-live.test.ts on Windows.
 */

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 120 });
});

function attemptFixture(name: string): { tempPath: string; worktreePath: string } {
  const tempPath = fs.mkdtempSync(path.join(os.tmpdir(), `ef-tierc-${name}-`));
  roots.push(tempPath);
  const worktreePath = path.join(tempPath, "w");
  fs.mkdirSync(worktreePath, { recursive: true });
  return { tempPath, worktreePath };
}

describe("TierCRestrictedTokenProvider job lifecycle (named broker and job-manager doubles)", () => {
  it("closes the job exactly once in finally when assignProcess throws, and writes a terminate directive", async () => {
    const { tempPath, worktreePath } = attemptFixture("job-close");
    let closed = 0;
    const brokerDouble = {
      async launch(input: { pidFile: string }) {
        fs.writeFileSync(input.pidFile, "12345");
        return { ok: false, error: "aborted" };
      },
    } as unknown as TierCBrokerApi;
    const provider = new TierCRestrictedTokenProvider({
      broker: brokerDouble,
      driveType: async () => "local",
      jobManager: {
        createJob: ({ name }) => ({ name }),
        assignProcess: () => {
          throw new Error("assign boom");
        },
        closeJob: () => {
          closed += 1;
        },
      },
    });
    await expect(
      provider.executeCommand(
        { id: "att-1", tier: "C", worktreePath, tempPath, capabilitySid: createSyntheticCapabilitySid() } as never,
        { commandId: "cmd-1", executable: process.execPath, args: ["-e", "0"] },
      ),
    ).rejects.toThrow("assign boom");
    expect(closed).toBe(1);
    expect(fs.readFileSync(path.join(tempPath, "cmd-1.control"), "utf8")).toBe("terminate");
  });

  it("terminates a suspended command when its abort signal fires, closes the job once, and never resumes it", async () => {
    const { tempPath, worktreePath } = attemptFixture("abort");
    let closed = 0;
    const ac = new AbortController();
    const brokerDouble = {
      async launch(input: { pidFile: string; controlFile: string }) {
        fs.writeFileSync(input.pidFile, "22222");
        const clock = useTestClock();
        while (!fs.existsSync(input.controlFile)) await clock.advance(15);
        return { ok: false, error: `control:${fs.readFileSync(input.controlFile, "utf8")}` };
      },
    } as unknown as TierCBrokerApi;
    const provider = new TierCRestrictedTokenProvider({
      broker: brokerDouble,
      driveType: async () => "local",
      jobManager: {
        createJob: ({ name }) => ({ name }),
        assignProcess: () => {
          ac.abort();
        },
        closeJob: () => {
          closed += 1;
        },
      },
    });
    await expect(
      provider.executeCommand(
        { id: "att-2", tier: "C", worktreePath, tempPath, capabilitySid: createSyntheticCapabilitySid() } as never,
        { commandId: "cmd-2", executable: process.execPath, args: ["-e", "0"], signal: ac.signal },
      ),
    ).rejects.toThrow(/control:terminate|aborted/);
    expect(closed).toBe(1);
    expect(fs.readFileSync(path.join(tempPath, "cmd-2.control"), "utf8")).toBe("terminate");
  });

  it("refuses to launch when the signal is already aborted, and never calls the broker", async () => {
    const { tempPath, worktreePath } = attemptFixture("pre-aborted");
    let launches = 0;
    const brokerDouble = {
      async launch() {
        launches += 1;
        return { ok: true, exitCode: 0 };
      },
    } as unknown as TierCBrokerApi;
    const provider = new TierCRestrictedTokenProvider({ broker: brokerDouble, driveType: async () => "local" });
    const ac = new AbortController();
    ac.abort();
    await expect(
      provider.executeCommand(
        { id: "att-3", tier: "C", worktreePath, tempPath, capabilitySid: createSyntheticCapabilitySid() } as never,
        { commandId: "cmd-3", executable: process.execPath, args: ["-e", "0"], signal: ac.signal },
      ),
    ).rejects.toThrow("aborted before launch");
    expect(launches).toBe(0);
  });
});
