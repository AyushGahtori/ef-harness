// covers: AREA-PLUGIN — the client reports "catching up" only while its events.subscribe batch (the replay of missed events) is read
import { describe, expect, it } from "vitest";
import type { EfPluginConfig } from "../src/server/config.js";
import { HarnessdClient } from "../src/server/harnessd/client.js";

const config: EfPluginConfig = {
  pipePath: "\\\\.\\pipe\\efharness-catching-up",
  profileDir: "C:/tmp/ef-catching-up",
  tokenPath: "C:/tmp/ef-catching-up/session.token",
  autoLaunch: false,
  nodePath: "node",
  daemonEntry: undefined,
  daemonVersion: undefined,
  launchTimeoutMs: 1_000,
  bootTimeoutMs: 1_000,
  turnTimeoutMs: 1_000,
  logFile: undefined,
};

/** The private seams subscribe() uses: the epoch, the resync snapshot and the raw call. */
interface Seams {
  epoch: number;
  rebase: () => Promise<void>;
  rawCall: (method: string, params: Record<string, unknown>) => Promise<unknown>;
  subscribe: () => Promise<void>;
}

describe("HarnessdClient.catchingUp", () => {
  it("is true while the subscribe batch is read and false once it returns", async () => {
    const client = new HarnessdClient(config, () => undefined);
    const seams = client as unknown as Seams;
    seams.epoch = 1;
    seams.rebase = async () => undefined;
    const seen: boolean[] = [];
    seams.rawCall = async () => {
      seen.push(client.catchingUp);
      return { status: "live" };
    };
    await seams.subscribe();
    expect(seen).toEqual([true]);
    expect(client.catchingUp).toBe(false);
  });

  it("is cleared even when the subscribe call fails", async () => {
    const client = new HarnessdClient(config, () => undefined);
    const seams = client as unknown as Seams;
    seams.epoch = 1;
    seams.rebase = async () => undefined;
    seams.rawCall = async () => {
      throw new Error("pipe dropped");
    };
    await expect(seams.subscribe()).rejects.toThrow("pipe dropped");
    expect(client.catchingUp).toBe(false);
  });
});
