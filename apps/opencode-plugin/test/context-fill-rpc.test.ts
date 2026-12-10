import { describe, expect, it } from "vitest";
import {
  SWARM_PAGE_LIMIT,
  isMethodNotFound,
  readContextFill,
  type SwarmLogReader,
} from "../src/server/context-panel.js";

// BUG-040: the context meter asks the daemon for its latest fill (`context.fill`) and reads the log only from an older daemon.

type Call = { method: string; params: Record<string, unknown> };

function clientWith(answer: (method: string, params: Record<string, unknown>) => unknown) {
  const calls: Call[] = [];
  const call = async (method: string, params: Record<string, unknown> = {}) => {
    calls.push({ method, params });
    const reply = answer(method, params);
    if (reply instanceof Error) throw reply;
    return reply;
  };
  const client: SwarmLogReader = { call: call as SwarmLogReader["call"] };
  return { client, calls };
}

const envelope = (seq: number, event: Record<string, unknown>) => ({ seq, projectId: "p1", event });

describe("readContextFill with context.fill", () => {
  it("returns the daemon's percent as a fraction and reads no log page", async () => {
    const { client, calls } = clientWith((method) => (method === "context.fill" ? { percent: 42, updatedAt: 5 } : {}));

    expect(await readContextFill(client, "p1")).toBeCloseTo(0.42);
    expect(calls).toEqual([{ method: "context.fill", params: { projectId: "p1" } }]);
  });

  it("returns null when the daemon has no context.updated yet, without reading the log", async () => {
    const { client, calls } = clientWith(() => ({ percent: null, updatedAt: null }));

    expect(await readContextFill(client, "p1")).toBeNull();
    expect(calls.map((call) => call.method)).toEqual(["context.fill"]);
  });

  it("clamps an out-of-range percent", async () => {
    const { client } = clientWith(() => ({ percent: 180, updatedAt: 5 }));
    expect(await readContextFill(client, "p1")).toBe(1);
  });

  it("rethrows a failure that is not an older daemon's method-not-found", async () => {
    const { client, calls } = clientWith(() => new Error("project is not open"));

    await expect(readContextFill(client, "p1")).rejects.toThrow("project is not open");
    expect(calls.map((call) => call.method)).toEqual(["context.fill"]);
  });
});

describe("readContextFill against an older daemon", () => {
  it("reads the head and one page, and returns null for an empty log", async () => {
    const { client, calls } = clientWith((method, params) => {
      if (method === "context.fill") return new Error("method not found: context.fill");
      // Both the head read (limit 1) and the one page read come back empty for an empty log.
      void params;
      return { projectId: "p1", events: [], nextAfterSeq: 0, latestSeq: 0, hasMore: false, skipped: [] };
    });

    expect(await readContextFill(client, "p1")).toBeNull();
    expect(calls.map((call) => call.method)).toEqual(["context.fill", "swarm.events.since", "swarm.events.since"]);
    expect(calls[2]?.params).toMatchObject({ afterSeq: 0, limit: SWARM_PAGE_LIMIT });
  });

  it("treats a reply without a percent key as an older daemon and reads the log", async () => {
    const { client, calls } = clientWith((method, params) => {
      if (method === "context.fill") return {};
      if (params.limit === 1) return { projectId: "p1", events: [], nextAfterSeq: 0, latestSeq: 300, hasMore: false, skipped: [] };
      return {
        projectId: "p1",
        events: [envelope(250, { t: "context.updated", at: 250, fill: 0.25, items: [] })],
        nextAfterSeq: 300,
        latestSeq: 300,
        hasMore: false,
        skipped: [],
      };
    });

    expect(await readContextFill(client, "p1")).toBe(0.25);
    expect(calls[2]?.params).toMatchObject({ afterSeq: 0, limit: SWARM_PAGE_LIMIT });
  });
});

describe("isMethodNotFound", () => {
  it("matches the daemon's method-not-found text and nothing else", () => {
    expect(isMethodNotFound(new Error("method not found: context.fill"))).toBe(true);
    expect(isMethodNotFound({ message: "Method not found: context.fill" })).toBe(true);
    expect(isMethodNotFound("method not found: context.fill")).toBe(true);
    expect(isMethodNotFound(new Error("project is not open"))).toBe(false);
  });
});
