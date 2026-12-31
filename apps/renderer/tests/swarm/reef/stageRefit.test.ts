import { describe, expect, it } from "vitest";
import { computeStageFit } from "../../../src/swarm/reef/layout/scale.js";
import { createRng } from "../../../src/swarm/reef/director/random.js";
import { SceneDirector } from "../../../src/swarm/reef/director/SceneDirector.js";
import { deriveFrameInput } from "../../../src/swarm/reef/director/truth.js";
import { initialSwarmState, reduceSwarmState } from "../../../src/swarm/store/swarmStore.js";
import { envelope, PROJECT, T0 } from "../fixtures.js";

/** A window resize drives ReefCanvas to refit the stage. Each refit is a fresh, stateless computation. */
describe("stage refit on window resize (spec §7)", () => {
  it("does not depend on the previous size: shrinking after growing gives the same fit as a cold start", () => {
    const grown = computeStageFit(1920, 1080);
    const shrunk = computeStageFit(960, 540);
    expect(shrunk).toEqual(computeStageFit(960, 540));
    expect(grown.scale).toBeGreaterThan(shrunk.scale);
  });

  it("moves seated workers to their desks' new places", () => {
    let state = reduceSwarmState(initialSwarmState(T0), { type: "reset", projectId: PROJECT, now: T0 });
    state = reduceSwarmState(state, {
      type: "events",
      origin: "live",
      items: [envelope(1, { t: "worker.spawned", at: T0, worker: { id: "w-1", handle: "a", hueSlot: 0, role: "builder", model: "m", threadId: null } })],
    });
    const director = new SceneDirector({ random: createRng(3) });
    director.apply(deriveFrameInput(null, state), T0);
    const wide = computeStageFit(1900, 1000).layout;
    director.setLayout(wide);
    const worker = director.snapshot().workers[0];
    expect([worker?.x, worker?.y]).toEqual([wide.benches[0]?.seat.x, wide.benches[0]?.seat.y]);
  });
});
