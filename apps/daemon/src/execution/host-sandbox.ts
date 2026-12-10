import {
  TierCRestrictedTokenProvider,
  WorktreeIsolationSelector,
  createHostSandboxSelector,
  enforcingVerdictOf,
  type EnforcingVerdict,
  type HardeningTier,
  type IsolationResolver,
} from "@ef-harness/sandbox";

export interface EnforcingSandbox {
  /** Resolves how each command runs: a hardening tier when present, else the worktree (with the guard when available). */
  readonly selector: IsolationResolver;
  /** The optional hardening tier, or "none". Kept for logs and the existing tier label. */
  readonly tier: HardeningTier;
  readonly provider: string | null;
  /** The one verdict that sandbox.status reports: isolation, guard, and the plain-language note. */
  readonly verdict: EnforcingVerdict;
}

/**
 * Probe the host once and build the isolation for this coordinator. Every coding agent runs in its own worktree, so
 * this never holds a build for lack of A, B, or D. A hardening tier is used when one can run, and the Tier C
 * low-integrity guard is used best-effort when the broker is available (shared warm broker, no extra launch cost).
 * When neither is available, commands run in the worktree with no OS guard, and the verdict says so.
 */
export async function openEnforcingSelector(): Promise<EnforcingSandbox> {
  const host = createHostSandboxSelector({
    settings: { pinTierDForLinuxParity: false },
  });
  await host.ensureProbed();
  // The verdict lives in one place (enforcingVerdictOf). sandbox.status derives its verdict from the same rule.
  const matrix = await host.diagnosticMatrix();
  const verdict = enforcingVerdictOf(matrix.tiers);
  const hardeningRow = verdict.tier === "none" ? undefined : matrix.tiers.find((row) => row.tier === verdict.tier);
  const selector = new WorktreeIsolationSelector({
    hardening: verdict.tier === "none" ? null : host,
    guard: verdict.guard === "C" ? new TierCRestrictedTokenProvider() : null,
  });
  return { selector, tier: verdict.tier, provider: hardeningRow?.title ?? null, verdict };
}
