// covers: AREA-SANDBOX — enforces with Tier A when every tier is available, and lists outcomes in preference order
import { describe, expect, it } from "vitest";
import {
  SandboxTierDetector,
  SandboxTierSelector,
  TIER_C_CAPABILITIES,
  detectSandboxTiers,
  enforcingVerdictOf,
} from "../../src/tier-c-d-selector/index.js";
import type {
  SandboxTierDetection,
  SandboxTierId,
  SandboxTierProvider,
  TierAvailability,
  TierAvailabilityProbe,
  TierCapabilityFlags,
} from "../../src/tier-c-d-selector/index.js";

function answers(
  available: Partial<Record<SandboxTierId, boolean>>,
  reasons: Partial<Record<SandboxTierId, string>> = {},
): Partial<Record<SandboxTierId, TierAvailability>> {
  const result: Partial<Record<SandboxTierId, TierAvailability>> = {};
  for (const tier of ["A", "B", "C", "D"] as const) {
    const isAvailable = available[tier];
    if (isAvailable === undefined) continue;
    const reason = reasons[tier];
    result[tier] = reason === undefined ? { available: isAvailable } : { available: isAvailable, reason };
  }
  return result;
}

/** Each call returns the next scripted answer; after the last one, the last answer repeats. */
function scriptedProbe(...script: Array<Partial<Record<SandboxTierId, TierAvailability>>>): TierAvailabilityProbe & { calls: number } {
  const probe = (async () => {
    const index = Math.min(probe.calls, script.length - 1);
    probe.calls += 1;
    return script[index] ?? {};
  }) as TierAvailabilityProbe & { calls: number };
  probe.calls = 0;
  return probe;
}

function outcomeOf(detection: SandboxTierDetection, tier: SandboxTierId) {
  const outcome = detection.outcomes.find((candidate) => candidate.tier === tier);
  if (outcome === undefined) throw new Error(`no outcome for tier ${tier}`);
  return outcome;
}

describe("detectSandboxTiers: the enforcing verdict", () => {
  it("enforces with Tier A when every tier is available, and lists outcomes in preference order", async () => {
    const detection = await detectSandboxTiers({
      probe: scriptedProbe(answers({ A: true, B: true, C: true, D: true })),
      timeoutMs: 1000,
    });

    expect(detection.enforcing).toMatchObject({ tier: "A", isolation: "worktree", guard: "C", label: "worktree + Tier A hardening + low-integrity guard" });
    expect(detection.timedOut).toBe(false);
    expect(detection.outcomes.map((outcome) => outcome.tier)).toEqual(["A", "B", "D", "C"]);
  });

  it("enforces with Tier B when only B is available", async () => {
    const detection = await detectSandboxTiers({
      probe: scriptedProbe(answers({ A: false, B: true, C: true, D: false })),
      timeoutMs: 1000,
    });

    expect(detection.enforcing).toMatchObject({ tier: "B", isolation: "worktree" });
  });

  it("enforces with Tier D when D is available, even with C also available", async () => {
    const detection = await detectSandboxTiers({
      probe: scriptedProbe(answers({ A: false, B: false, C: true, D: true })),
      timeoutMs: 1000,
    });

    expect(detection.enforcing).toMatchObject({ tier: "D", isolation: "worktree" });
  });

  it("never holds when only Tier C is available: the worktree runs with the low-integrity guard", async () => {
    const detection = await detectSandboxTiers({
      probe: scriptedProbe(answers({ A: false, B: false, C: true, D: false })),
      timeoutMs: 1000,
    });

    expect(detection.enforcing).toMatchObject({ tier: "none", isolation: "worktree", guard: "C", label: "worktree + low-integrity guard" });
    expect(detection.enforcing).not.toHaveProperty("held");
    expect(detection.enforcing.note).toContain("Not protected:");
    expect(detection.enforcing.notProtected).toContain("Network access is not limited.");
    expect(outcomeOf(detection, "C")).toMatchObject({ available: true, reason: "available" });
  });

  it("runs in the worktree with no guard when every tier is unavailable, and says what is not protected", async () => {
    const detection = await detectSandboxTiers({
      probe: scriptedProbe(
        answers(
          { A: false, B: false, C: false, D: false },
          { A: "MXC not installed", B: "Sandbox Users not provisioned", C: "restricted token failed", D: "no WSL2 or container" },
        ),
      ),
      timeoutMs: 1000,
    });

    expect(detection.enforcing).toMatchObject({ tier: "none", isolation: "worktree", guard: "none", label: "worktree (no guard)" });
    expect(detection.enforcing).not.toHaveProperty("held");
    expect(detection.enforcing.note).toContain("No OS guard is active");
    expect(outcomeOf(detection, "A")).toMatchObject({ reason: "MXC not installed" });
    expect(outcomeOf(detection, "B")).toMatchObject({ reason: "Sandbox Users not provisioned" });
    expect(outcomeOf(detection, "D")).toMatchObject({ reason: "no WSL2 or container" });
    expect(outcomeOf(detection, "C")).toMatchObject({ reason: "restricted token failed" });
  });

  it("treats a tier with no answer as not probed and unavailable", async () => {
    const detection = await detectSandboxTiers({
      probe: scriptedProbe(answers({ B: true })),
      timeoutMs: 1000,
    });

    expect(detection.enforcing.tier).toBe("B");
    expect(outcomeOf(detection, "A")).toMatchObject({ available: false, reason: "not probed", timedOut: false });
    expect(outcomeOf(detection, "C")).toMatchObject({ available: false, reason: "not probed", timedOut: false });
  });

  it("uses a generic reason when a tier answer carries none", async () => {
    const detection = await detectSandboxTiers({
      probe: scriptedProbe(answers({ A: true, B: false })),
      timeoutMs: 1000,
    });

    expect(outcomeOf(detection, "A").reason).toBe("available");
    expect(outcomeOf(detection, "B").reason).toBe("not available");
  });

  it("reports a probe that throws as failed, runs in the worktree, and does not mark a timeout", async () => {
    const detection = await detectSandboxTiers({
      probe: async () => {
        throw new Error("boom");
      },
      timeoutMs: 1000,
    });

    expect(detection.timedOut).toBe(false);
    expect(detection.enforcing).toMatchObject({ tier: "none", isolation: "worktree", guard: "none" });
    for (const outcome of detection.outcomes) {
      expect(outcome).toMatchObject({ available: false, reason: "probe failed: boom", timedOut: false });
    }
    expect(detection.enforcing.label).toBe("worktree (no guard)");
  });

  it("ignores a probe that does not finish in time and falls back to the worktree with a timeout reason", async () => {
    const detection = await detectSandboxTiers({
      probe: () => new Promise<never>(() => undefined),
      timeoutMs: 20,
    });

    expect(detection.timedOut).toBe(true);
    expect(detection.enforcing).toMatchObject({ tier: "none", isolation: "worktree", guard: "none" });
    for (const outcome of detection.outcomes) {
      expect(outcome).toMatchObject({
        available: false,
        reason: "probe did not finish within 20 ms",
        timedOut: true,
      });
    }
    expect(detection.enforcing.label).toBe("worktree (no guard)");
  });

  it("records the probe duration using the injected clock", async () => {
    const ticks = [1_000, 1_250];
    const detection = await detectSandboxTiers({
      probe: scriptedProbe(answers({ A: true })),
      timeoutMs: 1000,
      now: () => ticks.shift() ?? 0,
    });

    expect(detection.probedAt).toBe(1_000);
    expect(detection.durationMs).toBe(250);
  });
});

describe("enforcingVerdictOf: parity with the enforcing selector", () => {
  const TIERS: readonly SandboxTierId[] = ["A", "B", "C", "D"];

  function provider(tier: SandboxTierId, available: boolean): SandboxTierProvider {
    const caps: TierCapabilityFlags =
      tier === "C"
        ? TIER_C_CAPABILITIES
        : { fileWritesEnforced: true, secretReadsDenied: true, networkEnforced: true, requiresAdmin: tier === "B" };
    return {
      tier,
      capabilities: caps,
      probe: () => Promise.resolve({ tier, available, requiresAdmin: tier === "B", capabilities: caps, reason: available ? undefined : "unavailable" }),
      acquireWarmInstance: (spec) => Promise.resolve({ id: spec.attemptId, tier }),
      executeCommand: () => Promise.resolve({ exitCode: 0, stdout: "", stderr: "" }),
      spawnWrappedProcess: () => Promise.resolve({ pid: 4, tier }),
      disposeInstance: () => Promise.resolve(),
    } as unknown as SandboxTierProvider;
  }

  for (let mask = 0; mask < 16; mask += 1) {
    const available = Object.fromEntries(TIERS.map((tier, index) => [tier, (mask & (1 << index)) !== 0])) as Record<SandboxTierId, boolean>;
    const label = TIERS.filter((tier) => available[tier]).join("+") || "none";
    it(`agrees with the selector for availability ${label}`, async () => {
      const selector = new SandboxTierSelector({
        providers: {
          tierA: provider("A", available.A),
          tierB: provider("B", available.B),
          tierC: provider("C", available.C),
          tierD: provider("D", available.D),
        },
        settings: { pinTierDForLinuxParity: false },
      });
      await selector.ensureProbed();
      // openEnforcingSelector keeps A, B, or D as the hardening tier, and "none" when the selector would pick C.
      const active = selector.activeTier();
      const expected = active === "A" || active === "B" || active === "D" ? active : "none";

      const verdict = enforcingVerdictOf(TIERS.map((tier) => ({ tier, available: available[tier] })));
      expect(verdict.tier).toBe(expected);
      expect(verdict.isolation).toBe("worktree");
      expect(verdict.guard).toBe(available.C ? "C" : "none");
    });
  }
});

describe("SandboxTierDetector", () => {
  it("has no cached detection before the first probe", () => {
    const detector = new SandboxTierDetector({ probe: scriptedProbe(answers({ A: true })), timeoutMs: 1000 });

    expect(detector.cached).toBeNull();
  });

  it("probes once on detect() and serves the cached result afterwards", async () => {
    const probe = scriptedProbe(answers({ B: true }));
    const detector = new SandboxTierDetector({ probe, timeoutMs: 1000 });

    const first = await detector.detect();
    const second = await detector.detect();

    expect(probe.calls).toBe(1);
    expect(second).toBe(first);
    expect(detector.cached).toBe(first);
    expect(first.enforcing.tier).toBe("B");
  });

  it("re-probes on demand with reprobe() and replaces the cached result", async () => {
    let available = false;
    const probe = (async () => {
      probe.calls += 1;
      return answers({ D: available });
    }) as TierAvailabilityProbe & { calls: number };
    probe.calls = 0;
    const detector = new SandboxTierDetector({ probe, timeoutMs: 1000 });

    const unavailable = await detector.detect();
    expect(unavailable.enforcing.guard).toBe("none");

    available = true;
    const reprobed = await detector.reprobe();

    expect(probe.calls).toBe(2);
    expect(reprobed.enforcing).toMatchObject({ tier: "D", isolation: "worktree" });
    expect(detector.cached).toBe(reprobed);
  });

  it("shares one in-flight probe between concurrent callers", async () => {
    let release: (value: Partial<Record<SandboxTierId, TierAvailability>>) => void = () => undefined;
    const probe = (() => {
      probe.calls += 1;
      return new Promise<Partial<Record<SandboxTierId, TierAvailability>>>((resolve) => {
        release = resolve;
      });
    }) as TierAvailabilityProbe & { calls: number };
    probe.calls = 0;
    const detector = new SandboxTierDetector({ probe, timeoutMs: 1000 });

    const a = detector.detect();
    const b = detector.reprobe();
    const c = detector.detect();
    release(answers({ A: true }));
    const [first, second, third] = await Promise.all([a, b, c]);

    expect(probe.calls).toBe(1);
    expect(second).toBe(first);
    expect(third).toBe(first);
    expect(first.enforcing.tier).toBe("A");
  });

  it("calls onDetected with every detection, including re-probes", async () => {
    const seen: string[] = [];
    const detector = new SandboxTierDetector({
      probe: scriptedProbe(answers({ D: true })),
      timeoutMs: 1000,
      onDetected: (detection) => {
        seen.push(detection.enforcing.tier);
      },
    });

    await detector.detect();
    await detector.detect();
    await detector.reprobe();

    expect(seen).toEqual(["D", "D"]);
  });

  it("keeps a timed-out result until it is re-probed on demand", async () => {
    let calls = 0;
    const detector = new SandboxTierDetector({
      probe: () => {
        calls += 1;
        return calls === 1 ? new Promise<never>(() => undefined) : Promise.resolve(answers({ A: true }));
      },
      timeoutMs: 20,
    });

    const timedOut = await detector.detect();
    expect(timedOut.enforcing.tier).toBe("none");
    expect(timedOut.timedOut).toBe(true);

    const cachedAgain = await detector.detect();
    expect(calls).toBe(1);
    expect(cachedAgain).toBe(timedOut);

    const recovered = await detector.reprobe();
    expect(calls).toBe(2);
    expect(recovered.enforcing.tier).toBe("A");
    expect(detector.cached).toBe(recovered);
  });
});
