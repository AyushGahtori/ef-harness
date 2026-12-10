import net from "node:net";
import { describe, expect, it, vi } from "vitest";
import { pipeAccepts, verifyPipeHolder } from "../src/server/harnessd/launch.js";

const holder = { pipePath: "p", profileDir: "d", tokenPath: "t" };
const noSleep = async (): Promise<void> => {};

describe("a busy daemon is not a free pipe", () => {
  it("counts a connect that times out as taken", async () => {
    const socket = new net.Socket();
    socket.setTimeout = ((_ms: number, onTimeout: () => void) => (queueMicrotask(onTimeout), socket)) as typeof socket.setTimeout;
    const spy = vi.spyOn(net, "createConnection").mockReturnValue(socket);
    await expect(pipeAccepts("p")).resolves.toBe(true);
    spy.mockRestore();
  });

  it("waits for this profile's own busy daemon and never reports the pipe free", async () => {
    const answer = { pid: 7, daemonVersion: "v" };
    let probes = 0;
    await expect(
      verifyPipeHolder(holder, {
        probe: async () => (++probes > 3 ? answer : null),
        accepts: async () => true,
        sleep: noSleep,
        withinMs: 0,
        ownHolderPid: () => 7,
        busyWithinMs: 5_000,
      }),
    ).resolves.toEqual(answer);
  });

  it("says the daemon is busy, not that it belongs to another profile", async () => {
    await expect(
      verifyPipeHolder(holder, { probe: async () => null, accepts: async () => true, sleep: noSleep, withinMs: 0, ownHolderPid: () => 7, busyWithinMs: 0 }),
    ).rejects.toThrow(/pid 7 .* is not answering yet/);
  });
});
