// covers: AREA-EXEC — the settings page and /build words choose who builds
import { describe, expect, it } from "vitest";
import { inProcessDaemon } from "@ef-harness/test-kit/daemon.js";
import { buildCrewFrom, parseBuildCrew } from "../../src/execution/build-crew.js";

describe("build settings", () => {
  it("takes app subscription models in /build words", () => {
    expect(parseBuildCrew("L2=opencode:anthropic/claude-x L3=opencode:openai/gpt-x:high").levels).toEqual({
      L2: { model: "opencode:anthropic/claude-x" },
      L3: { model: "opencode:openai/gpt-x", effort: "high" },
    });
    expect(() => parseBuildCrew("L1=some-model:huge")).toThrow(/Use: \/build/);
  });

  it("drops anything the settings page sends that it does not know", () => {
    expect(buildCrewFrom({ maxAgents: 40, levels: { L1: { model: "m", effort: "extreme" }, L9: { model: "m" }, L2: {} } })).toEqual({ levels: { L1: { model: "m" } } });
  });

  it("keeps the web look-up switch, on unless turned off", async () => {
    const daemon = await inProcessDaemon();
    try {
      await daemon.hello();
      expect(await daemon.call("planning.effort.get", {})).toMatchObject({ webLookUp: true });
      expect(await daemon.call("planning.web.set", { on: false }, "web-1")).toMatchObject({ webLookUp: false });
      expect(await daemon.call("planning.effort.get", {})).toMatchObject({ webLookUp: false });
      await expect(daemon.call("planning.web.set", { on: "no" }, "web-2")).rejects.toThrow("on must be true or false");
    } finally {
      await daemon.close();
    }
  });

  it("saves the page's choice and gives it back", async () => {
    const daemon = await inProcessDaemon();
    try {
      await daemon.hello();
      const crew = { maxAgents: 3, levels: { L3: { model: "opencode:anthropic/claude-x", effort: "max" } } };
      expect(await daemon.call("crew.set", { crew }, "crew-1")).toEqual({ crew });
      expect(await daemon.call("crew.get", {})).toEqual({ crew });
    } finally {
      await daemon.close();
    }
  });
});
