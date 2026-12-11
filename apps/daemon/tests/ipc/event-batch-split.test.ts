import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { tempDir, uniquePipe } from "@ef-harness/test-kit/temp.js";
import {
  CATCHUP_REPLAY_MAX_EVENTS,
  EVENT_BATCH_MAX_BYTES,
  EVENTS_RESYNC_TYPE,
  capCatchupReplay,
  planEventBatches,
  type BatchEvent,
  HarnessDaemon,
  type HarnessdOptions,
} from "../../src/bootstrap/daemon-server.js";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function event(seq: number, payload: unknown, projectId: string | null = "p1"): BatchEvent {
  return { seq, id: `evt-${String(seq)}`, type: "pipeline.stage", payload, projectId };
}

function noticeBytes(params: unknown): number {
  return Buffer.byteLength(JSON.stringify({ jsonrpc: "2.0", method: "events.batch", params }), "utf8");
}

describe("events.batch is split before it is encoded", () => {
  it("splits a batch over 1 MiB into contiguous chunks that each stay under 1 MiB", () => {
    const body = "x".repeat(400_000);
    const events = [event(10, { body }), event(11, { body }), event(12, { body })];
    const whole = noticeBytes({ from_seq: 10, to_seq: 12, events });
    expect(whole).toBeGreaterThan(EVENT_BATCH_MAX_BYTES);

    const chunks = planEventBatches(events);
    expect(chunks.length).toBeGreaterThan(1);
    let previousTo = chunks[0]!.from_seq - 1;
    for (const chunk of chunks) {
      expect(noticeBytes(chunk)).toBeLessThanOrEqual(EVENT_BATCH_MAX_BYTES);
      expect(chunk.from_seq).toBe(previousTo + 1);
      expect(chunk.to_seq).toBeGreaterThanOrEqual(chunk.from_seq);
      previousTo = chunk.to_seq;
    }
    expect(chunks[0]).toMatchObject({ from_seq: 10, to_seq: 11 });
    expect(chunks.at(-1)).toMatchObject({ from_seq: 12, to_seq: 12 });
  });

  it("keeps a filtered project's seq span so the cursor does not see a gap", () => {
    const chunks = planEventBatches(
      [event(1, { n: 1 }, "a"), event(2, { n: 2 }, "b"), event(3, { n: 3 }, "a")],
      new Set(["a"]),
    );
    expect(chunks).toEqual([
      {
        from_seq: 1,
        to_seq: 3,
        events: [event(1, { n: 1 }, "a"), event(3, { n: 3 }, "a")],
      },
    ]);
  });

  it("logs a planned split at debug, not error", () => {
    const dir = tempDir("ef-batch-split");
    dirs.push(dir);
    const options: HarnessdOptions = {
      profileDir: dir,
      pipePath: uniquePipe("ef-batch-split"),
      daemonVersion: "test",
      sandboxTier: "off",
      idleMs: 60_000,
      handshakeMs: 1_000,
      simTask: false,
      simStepMs: 1,
      diffNote: "",
      largeDiffBytes: 1,
    };
    const daemon = new HarnessDaemon(options);
    const written: Buffer[] = [];
    const conn = {
      projectFilter: null,
      dead: false,
      pumping: false,
      control: [] as Buffer[],
      binary: [] as Buffer[],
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
    const body = "y".repeat(400_000);
    (
      daemon as unknown as { sendBatch: (target: unknown, events: readonly BatchEvent[]) => void }
    ).sendBatch(conn, [event(1, { body }), event(2, { body }), event(3, { body })]);

    expect(written.length).toBeGreaterThan(1);
    for (const frame of written) {
      const payload = frame.subarray(5).toString("utf8");
      expect(Buffer.byteLength(payload, "utf8")).toBeLessThanOrEqual(EVENT_BATCH_MAX_BYTES);
    }
    const log = fs.readFileSync(path.join(dir, "logs", "harnessd.jsonl"), "utf8");
    const rows = log
      .split("\n")
      .filter((line) => line.includes("ipc.events_batch_split") || line.includes("ipc.notify_frame_too_large"))
      .map((line) => JSON.parse(line) as { level: string; msg: string });
    expect(rows.some((row) => row.msg === "ipc.events_batch_split" && row.level === "debug")).toBe(true);
    expect(rows.some((row) => row.level === "error")).toBe(false);
  });
});

describe("reconnect catch-up", () => {
  it("sends only the last N events per project plus the resync marker", () => {
    const extra = 40;
    const total = CATCHUP_REPLAY_MAX_EVENTS + extra;
    const rows = Array.from({ length: total }, (_, index) => event(index + 1, { n: index }, "p1"));
    const capped = capCatchupReplay(rows);
    const marker = capped.find((row) => row.type === EVENTS_RESYNC_TYPE);
    const kept = capped.filter((row) => row.type !== EVENTS_RESYNC_TYPE);
    expect(marker).toMatchObject({
      seq: 1,
      id: `events-resync-1-${String(extra)}`,
      type: EVENTS_RESYNC_TYPE,
      projectId: null,
      payload: {
        reason: "catchup_capped",
        omitted: extra,
        maxPerProject: CATCHUP_REPLAY_MAX_EVENTS,
        fromSeq: 1,
        toSeq: extra,
      },
    });
    expect(kept).toHaveLength(CATCHUP_REPLAY_MAX_EVENTS);
    expect(kept[0]?.seq).toBe(extra + 1);
    expect(kept.at(-1)?.seq).toBe(total);
    expect(capped[0]?.type).toBe(EVENTS_RESYNC_TYPE);
  });

  it("leaves a catch-up that already fits unchanged, with no marker", () => {
    const rows = [event(1, { n: 1 }, "a"), event(2, { n: 2 }, "b")];
    expect(capCatchupReplay(rows)).toEqual(rows);
  });

  it("caps each project on its own and still includes the marker", () => {
    const rows = [
      event(1, { n: 1 }, "a"),
      event(2, { n: 2 }, "b"),
      event(3, { n: 3 }, "a"),
      event(4, { n: 4 }, "b"),
      event(5, { n: 5 }, "a"),
    ];
    const capped = capCatchupReplay(rows, 1);
    const kept = capped.filter((row) => row.type !== EVENTS_RESYNC_TYPE).map((row) => row.seq);
    expect(kept).toEqual([4, 5]);
    expect(capped.some((row) => row.type === EVENTS_RESYNC_TYPE)).toBe(true);
    const marker = capped.find((row) => row.type === EVENTS_RESYNC_TYPE);
    expect(marker?.payload).toMatchObject({ reason: "catchup_capped", omitted: 3 });
  });
});
