import { describe, expect, it, vi } from "vitest";
import type { HarnessdEvent } from "../src/server/harnessd/client.js";
import { failureKeyOf, offerNativeRetryUnlessShown } from "../src/server/retry-dedupe.js";
import { EfTurns, type Storage } from "../src/server/turn.js";
import { ProjectMap } from "../src/server/project-map.js";
import type { HarnessdClient } from "../src/server/harnessd/client.js";

// B4.3: one visible retry per failure. A card shown in an open turn for a failure replaces the native retry form for it.

const noopLog = () => undefined;

function memoryStorage(): Storage {
  const map = new Map<string, unknown>();
  return {
    get: async (key) => map.get(key),
    set: async (key, value) => {
      map.set(key, value);
    },
  };
}

function turns(): EfTurns {
  const client = { connected: true, sequence: 1, projectScope: null, call: vi.fn(async () => ({})), on: vi.fn(), off: vi.fn(), registerHost: vi.fn() };
  const projects = new ProjectMap(client as unknown as HarnessdClient, "/repo", noopLog);
  return new EfTurns(client as unknown as HarnessdClient, projects, memoryStorage(), noopLog);
}

const failed = (payload: Record<string, unknown>, projectId = "proj-1"): HarnessdEvent =>
  ({ seq: 9, type: "pipeline.failed", payload, projectId }) as HarnessdEvent;

describe("the key a failure is remembered by", () => {
  it("is its work item, else its project", () => {
    expect(failureKeyOf(failed({ workItemId: "w-1" }))).toBe("work:w-1");
    expect(failureKeyOf(failed({}, "proj-9"))).toBe("project:proj-9");
  });
});

describe("the native retry form after a card", () => {
  it("is skipped when a card for the same failure was shown in the open turn", async () => {
    const t = turns();
    const offer = vi.fn();
    t.streamOpened();
    offerNativeRetryUnlessShown(t, "work:w-1", offer);
    expect(offer).not.toHaveBeenCalled();

    await t.retryOffer("Planning stopped at architecture: boom", "work:w-1");
    t.streamClosed();

    expect(offer).not.toHaveBeenCalled();
  });

  it("shows when no open turn showed a card for that failure", async () => {
    const t = turns();
    const offer = vi.fn();
    t.streamOpened();
    offerNativeRetryUnlessShown(t, "work:w-2", offer);
    await t.retryOffer("Planning stopped: other failure", "work:w-1");
    t.streamClosed();
    expect(offer).toHaveBeenCalledTimes(1);
  });

  it("shows at once when no turn is open", () => {
    const t = turns();
    const offer = vi.fn();
    offerNativeRetryUnlessShown(t, "work:w-3", offer);
    expect(offer).toHaveBeenCalledTimes(1);
  });
});
