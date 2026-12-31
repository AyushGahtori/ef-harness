import { describe, expect, it } from "vitest";
import { briefTitle, looksLikeId, readableText } from "../../../src/swarm/store/words.js";
import type { SwarmModel } from "../../../src/swarm/store/model.js";
import { replayView } from "../../../src/swarm/panel/SwarmPanel.js";

describe("words shown to the owner", () => {
  it("recognises raw ids and keeps file names and plain words", () => {
    expect(looksLikeId("DISCOVERY:PROJECT-LK3J9")).toBe(true);
    expect(looksLikeId("build:t-001")).toBe(true);
    expect(looksLikeId("schema.ts")).toBe(false);
    expect(looksLikeId("database schema")).toBe(false);
  });

  it("takes a task's title from its brief", () => {
    const board = [{ kind: "brief", to: ["build:t-001"], body: "Brief: Settings page (attempt 2)" }];
    expect(briefTitle({ board, contextRequests: [] } as unknown as SwarmModel, "build:t-001")).toBe("Settings page");
  });

  it("drops text that is only an id", () => {
    expect(readableText("build:t-001")).toBeNull();
  });

  it("names a replay as playing or paused, never as live", () => {
    expect(replayView(true).word).toBe("Replaying");
    expect(replayView(false).word).toBe("Paused replay");
  });
});
