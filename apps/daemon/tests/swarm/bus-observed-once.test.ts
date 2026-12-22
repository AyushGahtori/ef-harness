// covers: EF Center plan A12 — one bus event is one worker event, so tokens and cost are not counted twice
import { describe, expect, it } from "vitest";
import { HarnessDaemon } from "../../src/bootstrap/daemon-server.js";

interface Publishing {
  publishBusEvents(events: readonly { type: string; payload: Record<string, unknown> }[]): void;
}

describe("bus events and the worker view", () => {
  it.each([
    ["while persisting is off", null],
    ["in a read-write project", { project: { mode: "readwrite" } }],
  ])("observes a completed model call once %s", (_name, bundle) => {
    const observed: string[] = [];
    const daemon = Object.assign(Object.create(HarnessDaemon.prototype) as Publishing, {
      invalidateProjectSummaries: () => {},
      swarm: { observeBus: (items: readonly { type: string }[]) => observed.push(...items.map((item) => item.type)) },
      sectionPublisher: { mark: () => {} },
      activityFeed: { record: () => {} },
      eventProjectId: () => null,
      bundle,
    });
    try {
      daemon.publishBusEvents([{ type: "model.thinking.completed", payload: { callId: "c1", outputTokens: 10 } }]);
    } catch {
      // Storing the event needs a real database; what is under test happens before that.
    }
    expect(observed).toEqual(["model.thinking.completed"]);
  });
});
