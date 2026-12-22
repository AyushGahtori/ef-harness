// covers: AREA-PLUGIN — parking a real harnessd: harnessd refuses a park without op_id in the params (the old plugin call), the plugin's park is accepted, and a stale daemon really exits
import { NamedPipeClient } from "@ef-harness/ipc";
import { describe, expect, it } from "vitest";
import { resolveConfig } from "../src/server/config.js";
import { parkDaemon, probeDaemon, readReadyIdentity, retireStaleDaemon } from "../src/server/harnessd/launch.js";
import { builtDaemonPresent, sleep, startRealDaemon, until } from "./support/live.js";
import { repoRoot } from "@ef-harness/test-kit";

const START_MS = 60_000;

/** True while the pid exists (ESRCH means it is gone; EPERM means it exists under another user). */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return typeof error === "object" && error !== null && "code" in error && error.code === "EPERM";
  }
}

describe("parking a real harnessd", () => {
  it("refuses a mutating call with no op_id at all, and leaves the daemon running", async () => {
    if (!builtDaemonPresent()) throw new Error("the daemon is not built: run pnpm build, then pnpm --filter @ef-harness/opencode-plugin build");
    const daemon = await startRealDaemon({ sim: true });
    try {
      const client = new NamedPipeClient({
        pipePath: daemon.pipePath,
        tokenPath: daemon.tokenPath,
        clientName: "park-without-opid-in-params",
        requestTimeoutMs: 5_000,
        heartbeatMs: 0,
        maxRetries: 0,
      });
      await client.start();
      await expect(client.request("daemon.parkAndExit", {})).rejects.toThrow(/op_id required/);
      await client.close();
      await sleep(300);
      expect(alive(daemon.pid)).toBe(true);
    } finally {
      await daemon.stop();
    }
  }, START_MS);

  it("parks a live daemon: the park is accepted and the daemon exits", async () => {
    if (!builtDaemonPresent()) throw new Error("the daemon is not built: run pnpm build, then pnpm --filter @ef-harness/opencode-plugin build");
    const daemon = await startRealDaemon({ sim: true });
    try {
      const config = resolveConfig({ profileDir: daemon.profileDir, pipePath: daemon.pipePath }, {}, []);
      const probe = await probeDaemon(config);
      expect(probe?.pid).toBe(daemon.pid);
      await parkDaemon(config);
      await until("the parked daemon to exit", () => !alive(daemon.pid), 20_000);
      expect(await probeDaemon(config)).toBeNull();
    } finally {
      await daemon.stop();
    }
  }, START_MS);

  it("retires a stale daemon with the real park, pid check and ready file, and leaves nothing listening", async () => {
    if (!builtDaemonPresent()) throw new Error("the daemon is not built: run pnpm build, then pnpm --filter @ef-harness/opencode-plugin build");
    const daemon = await startRealDaemon({ sim: true });
    try {
      const config = resolveConfig({ profileDir: daemon.profileDir, pipePath: daemon.pipePath }, {}, []);
      const probe = await probeDaemon(config);
      if (!probe) throw new Error("no daemon answered the probe");
      await retireStaleDaemon(probe, {
        park: () => parkDaemon(config),
        alive,
        terminate: (pid) => {
          process.kill(pid);
        },
        readReady: () => readReadyIdentity(daemon.profileDir),
        sleep,
        log: () => {},
        gracefulMs: 15_000,
        terminateMs: 5_000,
      });
      expect(alive(daemon.pid)).toBe(false);
      expect(await probeDaemon(config)).toBeNull();
    } finally {
      await daemon.stop();
    }
  }, START_MS);
});
