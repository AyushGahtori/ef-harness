import { SandboxTierSelector, createHostSandboxSelector } from "@ef-harness/sandbox";

export interface EnforcingSandbox {
  readonly selector: SandboxTierSelector;
  readonly tier: "A" | "B" | "D" | "UNSANDBOXED" | "none";
  readonly provider: string | null;
  readonly unsandboxedOptIn: boolean;
}

/**
 * Probe the host and keep a real A/B/D tier when one can run.
 * Tier C cannot execute in a checkout that already has files.
 * With no A/B/D tier, unsandboxed execution is used only after an explicit project opt-in.
 * Otherwise the selector holds.
 */
export async function openEnforcingSelector(optedIn: boolean): Promise<EnforcingSandbox> {
  const selector = createHostSandboxSelector({
    settings: { runUnsandboxed: false, pinTierDForLinuxParity: false },
  });
  await selector.ensureProbed();
  const active = selector.activeTier();
  const strong = active === "A" || active === "B" || active === "D";
  if (strong) {
    const matrix = await selector.diagnosticMatrix();
    const provider = matrix.tiers.find((row) => row.tier === active)?.title ?? null;
    return { selector, tier: active, provider, unsandboxedOptIn: false };
  }
  if (optedIn) {
    selector.setRunUnsandboxed(true);
    return { selector, tier: "UNSANDBOXED", provider: null, unsandboxedOptIn: true };
  }
  return {
    selector: new SandboxTierSelector({
      providers: {},
      settings: { runUnsandboxed: false, pinTierDForLinuxParity: false },
    }),
    tier: "none",
    provider: null,
    unsandboxedOptIn: false,
  };
}
