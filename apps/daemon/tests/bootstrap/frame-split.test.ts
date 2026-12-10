// covers: AREA-BOOT — frame codec splits oversized event batches and rpc replies instead of crashing
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FrameCodec } from "../../src/bootstrap/frame-codec.js";
import { FrameTooLargeError } from "../../src/bootstrap/errors.js";
import { HarnessDaemon, type HarnessdOptions } from "../../src/bootstrap/daemon-server.js";
import { tempDir, uniquePipe } from "@ef-harness/test-kit/temp.js";
import { useTestClock } from "@ef-harness/test-kit/clock.js";

const dirs: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function options(profileDir: string): HarnessdOptions {
  return {
    profileDir,
    pipePath: uniquePipe("ef-frame-split-test"),
    daemonVersion: "test",
    sandboxTier: "off",
    idleMs: 60_000,
    handshakeMs: 1_000,
    simTask: false,
    simStepMs: 1,
    diffNote: "",
    largeDiffBytes: 1,
  };
}

function connection(): { control: Buffer[]; written: Buffer[]; socket: { write: (frame: Buffer) => boolean; once: () => void; end: () => void; destroy: () => void } } {
  const written: Buffer[] = [];
  return {
    control: [],
    written,
    socket: {
      write(frame: Buffer) {
        written.push(frame);
        return true;
      },
      once() {
        return undefined;
      },
      end() {
        return undefined;
      },
      destroy() {
        return undefined;
      },
    },
  };
}

describe("harnessd frame errors", () => {
  it("splits an oversized event batch instead of crashing", () => {
    const dir = tempDir("ef-frame");
    dirs.push(dir);
    const daemon = new HarnessDaemon(options(dir));
    const real = FrameCodec.encodeJson;
    vi.spyOn(FrameCodec, "encodeJson").mockImplementation((payload: Uint8Array) => {
      const text = Buffer.from(payload).toString("utf8");
      if (text.includes("evt-a") && text.includes("evt-b")) throw new FrameTooLargeError(text.length, 8);
      return real.call(FrameCodec, payload);
    });
    const conn = connection();
    (
      daemon as unknown as {
        sendBatch: (target: unknown, events: readonly unknown[]) => void;
      }
    ).sendBatch(conn, [
      { seq: 1, id: "evt-a", type: "pipeline.stage", payload: { n: "a" } },
      { seq: 2, id: "evt-b", type: "pipeline.stage", payload: { n: "b" } },
    ]);
    const log = fs.readFileSync(path.join(dir, "logs", "harnessd.jsonl"), "utf8");
    expect(log).toContain("ipc.notify_frame_too_large");
    expect(conn.written).toHaveLength(2);
  });

  it("turns an oversized rpc reply into an error frame without an unhandled rejection", async () => {
    const clock = useTestClock();
    const dir = tempDir("ef-reply");
    dirs.push(dir);
    const daemon = new HarnessDaemon(options(dir));
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    const real = FrameCodec.encodeJson;
    vi.spyOn(FrameCodec, "encodeJson").mockImplementation((payload: Uint8Array) => {
      const text = Buffer.from(payload).toString("utf8");
      if (text.includes("huge-result")) throw new FrameTooLargeError(text.length, 8);
      return real.call(FrameCodec, payload);
    });
    vi.spyOn(daemon as unknown as { dispatch: () => Promise<unknown> }, "dispatch").mockResolvedValue({
      marker: "huge-result",
    });
    const conn = { ...connection(), authed: true };
    try {
      (
        daemon as unknown as { onJson: (target: unknown, payload: Uint8Array) => void }
      ).onJson(conn, Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: 7, method: "snapshot.get", params: {} })));
      await clock.advance(30);
      expect(unhandled).toEqual([]);
      expect(conn.written.length).toBeGreaterThan(0);
      const body = conn.written[0]?.toString("utf8") ?? "";
      expect(body).toContain("\"error\"");
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });
});
