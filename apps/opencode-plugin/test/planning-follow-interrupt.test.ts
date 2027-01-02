// covers: the live planning view survives `speak` returning at admission, and an interrupt releases only that chat
import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import type { HarnessdClient, HarnessdEvent } from "../src/server/harnessd/client.js";
import { PlanningFollower } from "../src/server/planning-follow.js";
import type { TurnOutcome } from "../src/server/turn.js";

function setUp() {
  const bus = new EventEmitter();
  const turns: NonNullable<TurnOutcome["follow"]>[] = [];
  const follower = new PlanningFollower({
    client: bus as unknown as Pick<HarnessdClient, "on" | "off">,
    sessions: () => ["sess-1"],
    busy: () => false,
    // The host admits the reply and returns at once; the turn runs later.
    speak: async (_sessionID, outcome) => {
      turns.push(outcome.follow!);
    },
    accepts: () => true,
    log: () => undefined,
  });
  follower.start();
  let seq = 0;
  const feature = async (index: number): Promise<void> => {
    seq += 1;
    bus.emit("event", {
      seq,
      type: "pipeline.activity",
      payload: { stage: "planning", kind: "feature", status: "started", index, total: 3, text: `Planning feature ${String(index)}` },
    } as HarnessdEvent);
    await new Promise((resolve) => setImmediate(resolve));
  };
  bus.emit("event", { seq: 0, type: "pipeline.stage", payload: { stage: "planning", status: "started" } } as HarnessdEvent);
  return { follower, turns, feature };
}

describe("live planning view and chat turns", () => {
  it("keeps one turn per chat and keeps writing to it after speak returned", async () => {
    const { follower, turns, feature } = setUp();
    await new Promise((resolve) => setImmediate(resolve));
    const lines: string[] = [];
    void turns[0]!.run((line) => lines.push(line), new AbortController().signal);

    await feature(1);
    await feature(2);

    expect(turns).toHaveLength(1);
    expect(lines.join("\n")).toContain("Planning feature 2");
    follower.stop();
  });

  it("ends its live turn when the plugin is loaded again, so the chat is free for the next one", async () => {
    const { follower, turns } = setUp();
    await new Promise((resolve) => setImmediate(resolve));
    const closing = turns[0]!.run(() => undefined, new AbortController().signal);

    follower.stop();
    await expect(closing).resolves.toEqual({ text: "" });
  });

  it("after an interrupt stays quiet until the chat sends again, then opens one new turn", async () => {
    const { follower, turns, feature } = setUp();
    await new Promise((resolve) => setImmediate(resolve));
    const stop = new AbortController();
    const lines: string[] = [];
    const closing = turns[0]!.run((line) => lines.push(line), stop.signal);

    stop.abort();
    await expect(closing).resolves.toEqual({ text: "" });
    const written = lines.length;
    await feature(1);
    expect(turns).toHaveLength(1);
    expect(lines).toHaveLength(written);

    follower.attach("sess-1");
    await feature(2);
    expect(turns).toHaveLength(2);
    follower.stop();
  });
});
