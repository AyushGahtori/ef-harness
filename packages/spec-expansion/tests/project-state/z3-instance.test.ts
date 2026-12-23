// covers: AREA-SPEC — the Z3 module is loaded once per process (each load commits 2 GiB) and not at all for no claims
import { afterAll, describe, expect, it, vi } from "vitest";

const init = vi.fn(async () => ({
  em: {},
  Context: function () {
    return {
      Solver: class {
        set() {}
        addAndTrack() {}
        async check() {
          return "sat";
        }
      },
      Int: { const: () => ({ eq: () => ({}), ge: () => ({}) }) },
      Bool: { const: () => ({}) },
    };
  },
}));
vi.mock("z3-solver", () => ({ init, killThreads: vi.fn(async () => undefined) }));

// Fast files share one module graph: load a fresh copy under the mock, and leave none behind.
vi.resetModules();
const { solveSchedule } = await import("../../src/contradictions/z3-wasm.js");

afterAll(() => {
  vi.doUnmock("z3-solver");
  vi.resetModules();
});

describe("the Z3 session", () => {
  it("is not loaded without claims and is loaded once for many checks", async () => {
    expect((await solveSchedule([])).status).toBe("sat");
    expect(init).not.toHaveBeenCalled();
    const claims = [{ id: "c0", nodeId: "n", key: "order_cutoff" as const, minutes: 60 }];
    init.mockRejectedValueOnce(new RangeError("could not allocate memory"));
    await expect(solveSchedule(claims)).rejects.toThrow("could not allocate");
    init.mockClear();
    await solveSchedule(claims);
    await solveSchedule(claims);
    expect(init).toHaveBeenCalledTimes(1);
  });
});
