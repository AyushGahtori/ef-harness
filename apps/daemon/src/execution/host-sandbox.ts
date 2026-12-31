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

/** Who runs a build: it asks the computer once and keeps the answer. */
export interface SandboxHolder {
  sandboxChoice: EnforcingSandbox | null;
  sandboxOpening?: Promise<EnforcingSandbox> | undefined;
}

/**
 * The isolation this build uses. Finding it out can take three seconds (a Docker that does not answer), so a build asks
 * when it starts and goes on with other work; the first command waits only for what is left.
 */
export function sandboxOf(self: SandboxHolder): Promise<EnforcingSandbox> {
  if (self.sandboxChoice !== null) return Promise.resolve(self.sandboxChoice);
  self.sandboxOpening ??= openEnforcingSelector().then(
    (choice) => (self.sandboxChoice ??= choice),
    (error: unknown) => {
      self.sandboxOpening = undefined;
      throw error;
    },
  );
  return self.sandboxOpening;
}

/** The developer has said build commands may use the internet, for this project. */
export const META_NETWORK_ALLOWED = "sandbox_network_allowed";

/** Only a hardening tier (A, B or D) limits the network. The worktree and the Tier C guard do not. */
export const networkBlockedBy = (tier: HardeningTier): boolean => tier !== "none";

/** Why a build may not start yet, or null when it may. EF never promises an isolation the host cannot give. */
export function networkRefusal(tier: HardeningTier, allowed: boolean): string | null {
  if (networkBlockedBy(tier) || allowed) return null;
  return (
    "This computer has no sandbox that can block the internet, so commands run during a build can use your network " +
    "connection. If that is all right for this project, run /build allow-internet."
  );
}

/**
 * How the first setup's commands run. The build's own isolation, so a computer with no hardening tier is not held, but
 * only when the person allowed what that means (see `networkRefusal`). Without that yes the strict default stays, and
 * it holds. `notice` says so on screen when nothing limits the network.
 */
export function setupIsolation(
  sandbox: Pick<EnforcingSandbox, "selector" | "tier" | "verdict">,
  allowed: boolean,
): { readonly engine?: { readonly isolation: IsolationResolver; readonly unguardedFallback: true }; readonly notice?: string } {
  if (networkRefusal(sandbox.tier, allowed) !== null) return {};
  const engine = { isolation: sandbox.selector, unguardedFallback: true as const };
  if (networkBlockedBy(sandbox.tier)) return { engine };
  const guard = sandbox.verdict.guard === "C" ? "with only a limit on where they can write" : "with your own rights";
  return { engine, notice: `This computer has no sandbox that blocks the internet. The first setup's commands run ${guard}, as you allowed.` };
}
