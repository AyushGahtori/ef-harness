// covers: AREA-DISCOVERY — discovery.controls answers the default stage when the full read fails (stage chip never loading)
import { describe, expect, it } from "vitest";
import {
  DEFAULT_CONTROLS_STAGE,
  defaultDiscoveryControls,
  readDiscoveryControls,
  type DiscoveryControlsPort,
} from "../../src/discovery/discovery-controls.js";

function portWith(ensureProject: DiscoveryControlsPort["ensureProject"]): DiscoveryControlsPort {
  return {
    ensureProject,
    buildDepthRuntime: () => {
      throw new Error("depth runtime is not available");
    },
    readActiveCard: () => null,
  };
}

describe("discovery.controls default stage", () => {
  it("defaults a new project to MVP", () => {
    expect(DEFAULT_CONTROLS_STAGE).toBe("mvp");
    const controls = defaultDiscoveryControls();
    expect(controls.stage).toBe("mvp");
    expect(controls.stageLabel).toBe("MVP");
    expect(controls.degraded).toBe(true);
    expect(controls.autopilot.enabled).toBe(false);
    expect(controls.batchId).toBeNull();
  });

  it("answers the default stage, not an error, when the project cannot be opened yet", async () => {
    const controls = await readDiscoveryControls(
      portWith(async () => {
        throw new Error("No project folder is open yet.");
      }),
    );
    expect(controls.stage).toBe("mvp");
    expect(controls.stageLabel).toBe("MVP");
    expect(controls.degraded).toBe(true);
  });

  it("answers the default stage when a read inside the controls fails after the project opened", async () => {
    // A project runtime with no discovery repo: the catalog read throws, and the window still gets a stage.
    const controls = await readDiscoveryControls(portWith(async () => ({ stateDb: {} })));
    expect(controls.stage).toBe("mvp");
    expect(controls.recommendedOpen).toBe(0);
    expect(controls.mustAskOpen).toBe(0);
    expect(controls.degraded).toBe(true);
  });
});
