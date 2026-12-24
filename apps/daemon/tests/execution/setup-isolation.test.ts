// covers: AREA-EXECUTION — the first setup runs without a hardening tier only after the person's yes, and says so
import { describe, expect, it } from "vitest";
import { setupIsolation } from "../../src/execution/host-sandbox.js";

const sandbox = (tier: "none" | "A", guard: "C" | "none") => ({ selector: {} as never, tier, verdict: { guard } as never });

describe("first setup on a computer with no sandbox that blocks the internet", () => {
  it("is held until the person allows it", () => {
    expect(setupIsolation(sandbox("none", "none"), false)).toEqual({});
  });

  it("runs after the yes, and says so on screen", () => {
    const allowed = setupIsolation(sandbox("none", "none"), true);
    expect(allowed.engine?.unguardedFallback).toBe(true);
    expect(allowed.notice).toContain("your own rights, as you allowed");
    expect(setupIsolation(sandbox("none", "C"), true).notice).toContain("where they can write");
  });

  it("needs no notice where a hardening tier blocks the network", () => {
    expect(setupIsolation(sandbox("A", "none"), false).notice).toBeUndefined();
    expect(setupIsolation(sandbox("A", "none"), false).engine).toBeDefined();
  });
});
