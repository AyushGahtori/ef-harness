// covers: AREA-PLUGIN — L7: closing a window during a reply logs nothing, however many events arrive afterwards
import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { HarnessdBrainModel } from "../src/server/brain-model.js";
import type { HarnessdClient } from "../src/server/harnessd/client.js";
import { ProjectMap } from "../src/server/project-map.js";
import { EfTurns, type Storage } from "../src/server/turn.js";

const noopLog = () => undefined;
const storage: Storage = { get: async () => undefined, set: async () => undefined };

describe("a reply that is cancelled", () => {
  it("stops listening at once, so later events cannot write to the closed stream", async () => {
    const events = new EventEmitter();
    const failures: string[] = [];
    const client = {
      connected: true,
      sequence: 1,
      projectScope: null,
      call: vi.fn(async () => ({})),
      on: (name: string, listener: () => void) => events.on(name, listener),
      off: (name: string, listener: () => void) => events.off(name, listener),
      registerHost: vi.fn(),
    } as unknown as HarnessdClient;
    const turns = new EfTurns(client, new ProjectMap(client, "/repo", noopLog), storage, noopLog);
    let finish: (value: { text: string }) => void = () => undefined;
    (turns as unknown as { userText: () => Promise<{ text: string }> }).userText = () =>
      new Promise((resolve) => {
        finish = resolve;
      });
    const model = new HarnessdBrainModel("brain", client, turns, noopLog);
    const { stream } = await model.doStream({
      prompt: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
      headers: { "x-opencode-session-id": "ses-1" },
    });
    const reader = stream.getReader();
    await reader.read();
    await vi.waitFor(() => expect(events.listenerCount("event")).toBe(1));

    await reader.cancel();
    expect(events.listenerCount("event")).toBe(0);
    for (let seq = 1; seq <= 5; seq += 1) {
      try {
        events.emit("event", { seq, type: "pipeline.stage", payload: { stage: "architecture", status: "running" } });
      } catch (error) {
        failures.push(String(error));
      }
    }
    expect(failures).toEqual([]);
    // The turn that was already under way ends without an error of its own.
    finish({ text: "done" });
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
});
