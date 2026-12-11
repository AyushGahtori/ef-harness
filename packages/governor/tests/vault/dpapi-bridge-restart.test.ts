// covers: AREA-VAULT — a DPAPI bridge that does not start in time is killed and replaced; a key read retries once on a fresh bridge; a killed bridge's late output never answers a newer attempt
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BRIDGE_START_MS, WindowsDpapiMaterialStore, type BridgeStarter } from "../../src/vault/dpapi-store.js";
import { VaultError } from "../../src/vault/types.js";
import { repoRoot } from "@ef-harness/test-kit";

const TARGET = "EFHarness:vault:test-secret";
const SECRET = "sk-test-secret";

/**
 * A stand-in for the PowerShell bridge. `ready` decides whether it prints its ready line (and answers reads). A bridge
 * that is not ready stays silent, like a PowerShell that is still starting.
 */
class FakeBridge extends EventEmitter {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly stdin: { writable: boolean; write: (chunk: string) => boolean; end: () => void };
  exitCode: number | null = null;
  killed = false;

  constructor(readonly ready: boolean) {
    super();
    this.stdin = {
      writable: true,
      write: (chunk: string) => {
        for (const line of chunk.split("\n")) {
          if (line.trim().length === 0 || line === "EXIT") continue;
          const request = JSON.parse(line) as { id: number };
          if (this.ready) this.emitLine({ id: request.id, ok: true, plainB64: Buffer.from(SECRET, "utf8").toString("base64") });
        }
        return true;
      },
      end: () => {
        this.stdin.writable = false;
      },
    };
    if (ready) queueMicrotask(() => this.emitLine({ ready: true }));
  }

  emitLine(value: unknown): void {
    this.stdout.write(`${JSON.stringify(value)}\n`);
  }

  kill(): boolean {
    this.killed = true;
    return true;
  }
}

/** A starter that hands out one fake bridge per start; `plan` says whether the nth start is ready. */
function fakeStarter(plan: (start: number) => boolean): { starter: BridgeStarter; started: FakeBridge[] } {
  const started: FakeBridge[] = [];
  const starter: BridgeStarter = () => {
    const bridge = new FakeBridge(plan(started.length + 1));
    started.push(bridge);
    return bridge as unknown as ReturnType<BridgeStarter>;
  };
  return { starter, started };
}

describe.skipIf(process.platform !== "win32")("DPAPI bridge restart", () => {
  let dir = "";
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-dpapi-restart-"));
    vi.stubEnv("TEMP", dir);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("a slow bridge fails the read after one fresh retry; the next read starts a fresh bridge and succeeds", async () => {
    const { starter, started } = fakeStarter((start) => start >= 3);
    const store = new WindowsDpapiMaterialStore(path.join(dir, "vault"), starter);

    const first = store.readAndUnprotect(TARGET).then(
      () => null,
      (error: unknown) => error,
    );
    await vi.advanceTimersByTimeAsync(BRIDGE_START_MS + 1);
    await vi.advanceTimersByTimeAsync(BRIDGE_START_MS + 1);
    const failure = await first;
    expect(failure).toBeInstanceOf(VaultError);
    expect((failure as VaultError).code).toBe("dpapi_bridge");
    expect(started).toHaveLength(2);
    expect(started.every((bridge) => bridge.killed)).toBe(true);

    const second = await store.readAndUnprotect(TARGET);
    expect(second?.toString("utf8")).toBe(SECRET);
    expect(started).toHaveLength(3);
  });

  it("a stale ready from a killed bridge does not resolve the retry attempt", async () => {
    const { starter, started } = fakeStarter(() => false);
    const store = new WindowsDpapiMaterialStore(path.join(dir, "vault"), starter);

    let settled = false;
    const outcome = store.readAndUnprotect(TARGET).then(
      () => {
        settled = true;
        return "ok";
      },
      (error: unknown) => {
        settled = true;
        return error;
      },
    );
    await vi.advanceTimersByTimeAsync(BRIDGE_START_MS + 1);
    expect(started).toHaveLength(2);

    // The first bridge, killed at its timeout, prints ready late. It must not count for the second attempt.
    started[0]?.emitLine({ ready: true });
    await vi.advanceTimersByTimeAsync(10);
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(BRIDGE_START_MS + 1);
    expect(await outcome).toBeInstanceOf(VaultError);
    expect(started).toHaveLength(2);
  });

  it("retries once: a bridge that is ready on the retry returns the key in the same read", async () => {
    const { starter, started } = fakeStarter((start) => start === 2);
    const store = new WindowsDpapiMaterialStore(path.join(dir, "vault"), starter);

    const read = store.readAndUnprotect(TARGET);
    await vi.advanceTimersByTimeAsync(BRIDGE_START_MS + 1);
    const value = await read;
    expect(value?.toString("utf8")).toBe(SECRET);
    expect(started).toHaveLength(2);
    expect(started[0]?.killed).toBe(true);
  });
});
