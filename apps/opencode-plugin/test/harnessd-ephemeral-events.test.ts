import { describe, expect, it } from "vitest";
import type { EfPluginConfig } from "../src/server/config.js";
import { HarnessdClient, type HarnessdEvent } from "../src/server/harnessd/client.js";

/**
 * The daemon broadcasts live model thinking as ephemeral events: they are never stored, so they carry the daemon's
 * current head sequence, not a new one. The client used to drop every event whose seq was not above its cursor, so the
 * plugin never saw a thinking delta. These tests pin the batch handling without a running daemon.
 */

const config = { pipePath: "unused", tokenPath: "unused" } as unknown as EfPluginConfig;
const quiet = (): void => undefined;

function clientWithSink(): { client: HarnessdClient; seen: string[]; batch: (events: unknown[]) => void } {
  const client = new HarnessdClient(config, quiet);
  const seen: string[] = [];
  client.on("event", (event: HarnessdEvent) => seen.push(`${event.type}#${event.seq}`));
  const onBatch = (client as unknown as { onBatch(params: unknown): void }).onBatch.bind(client);
  return { client, seen, batch: (events) => onBatch({ from_seq: 0, to_seq: 0, events }) };
}

describe("HarnessdClient: ephemeral events reach the plugin", () => {
  it("delivers an ephemeral event even when its seq is the cursor already seen", () => {
    const { seen, batch } = clientWithSink();
    batch([{ seq: 5, type: "build.completed", payload: {} }]);
    expect(seen).toEqual(["build.completed#5"]);
    batch([{ seq: 5, type: "model.thinking.delta", payload: { textDelta: "thinking" }, ephemeral: true }]);
    expect(seen).toEqual(["build.completed#5", "model.thinking.delta#5"]);
  });

  it("still drops a stored event whose seq is not above the cursor (replays)", () => {
    const { seen, batch } = clientWithSink();
    batch([{ seq: 5, type: "build.completed", payload: {} }]);
    batch([{ seq: 5, type: "build.completed", payload: {} }, { seq: 4, type: "old", payload: {} }]);
    expect(seen).toEqual(["build.completed#5"]);
  });

  it("does not move the stored cursor for an ephemeral event", () => {
    const { client, seen, batch } = clientWithSink();
    batch([{ seq: 5, type: "build.completed", payload: {} }]);
    batch([{ seq: 40, type: "model.thinking.delta", payload: { textDelta: "x" }, ephemeral: true }]);
    batch([{ seq: 6, type: "next", payload: {} }]);
    expect(seen).toEqual(["build.completed#5", "model.thinking.delta#40", "next#6"]);
    expect((client as unknown as { lastSeq: number }).lastSeq).toBe(6);
  });

  it("keeps the order of a mixed batch", () => {
    const { seen, batch } = clientWithSink();
    batch([
      { seq: 1, type: "a", payload: {} },
      { seq: 1, type: "b", payload: {}, ephemeral: true },
      { seq: 2, type: "c", payload: {} },
    ]);
    expect(seen).toEqual(["a#1", "b#1", "c#2"]);
  });

  it("ignores malformed entries without throwing", () => {
    const { seen, batch } = clientWithSink();
    expect(() => batch([null, "x", { type: "no-seq", payload: {} }, { ephemeral: true, payload: {} }])).not.toThrow();
    expect(seen).toEqual([]);
  });
});
