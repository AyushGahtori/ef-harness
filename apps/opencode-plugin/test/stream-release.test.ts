import { describe, expect, it, vi } from "vitest";
import { HarnessdBrainModel } from "../src/server/brain-model.js";
import type { HarnessdClient } from "../src/server/harnessd/client.js";
import { ProjectMap } from "../src/server/project-map.js";
import { offerNativeRetryUnlessShown } from "../src/server/retry-dedupe.js";
import { EfTurns, type Storage } from "../src/server/turn.js";

// B5.1: a turn whose stream start throws still releases its open-stream count, so the native retry form is not held forever.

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

describe("a stream whose start throws", () => {
  it("returns the open-stream count to zero, so the native retry form fires later", async () => {
    const client = {
      connected: true,
      sequence: 1,
      projectScope: null,
      call: vi.fn(async () => ({})),
      on: vi.fn(),
      off: vi.fn(),
      registerHost: vi.fn(),
    } as unknown as HarnessdClient;
    const turns = new EfTurns(client, new ProjectMap(client, "/repo", noopLog), memoryStorage(), noopLog);
    // Throws inside start(), after the stream is marked open and outside the turn's own try/catch.
    (turns as unknown as { scripted: unknown }).scripted = {
      get: () => {
        throw new Error("scripted lookup broke");
      },
      set: () => undefined,
      delete: () => false,
    };
    const model = new HarnessdBrainModel("brain", client, turns, noopLog);

    const { stream } = await model.doStream({
      prompt: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
      headers: { "x-opencode-session-id": "ses-1" },
    });
    await expect(stream.getReader().read()).rejects.toThrow("scripted lookup broke");

    let released = false;
    turns.afterStreams(() => {
      released = true;
    });
    expect(released).toBe(true);
    const offer = vi.fn();
    offerNativeRetryUnlessShown(turns, "work:w-9", offer);
    expect(offer).toHaveBeenCalledTimes(1);
  });
});
