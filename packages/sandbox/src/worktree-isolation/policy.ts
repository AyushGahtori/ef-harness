/**
 * Worktree-per-agent isolation policy (docs/plans/WORKTREE-ISOLATION-PLAN.md).
 *
 * Every coding agent works in its own git worktree, so agents are isolated from each other. A worktree does not stop a
 * command from touching files outside it, reading secrets, or using the network. Those limits come from two optional
 * layers that are never a prerequisite:
 *   - the guard: the Windows low-integrity (Tier C) launch, used best-effort when the broker is available,
 *   - hardening: a Tier A, B, or D sandbox, used when one is present.
 * With neither, the build still runs in the worktree and the status says plainly what is not protected.
 */

export type IsolationGuard = "C" | "none";
export type HardeningTier = "A" | "B" | "D" | "none";

export interface IsolationDescription {
  readonly isolation: "worktree";
  readonly guard: IsolationGuard;
  readonly hardening: HardeningTier;
  /** Short status label, for example "worktree + low-integrity guard" or "worktree (no guard)". */
  readonly label: string;
  /** Plain-language note: what is protected, then what is not. */
  readonly note: string;
  readonly protects: readonly string[];
  readonly notProtected: readonly string[];
}

const PROTECTS_ALWAYS = [
  "Each agent edits its own git worktree on its own branch, so agents cannot overwrite each other's files.",
  "Agent file edits are limited to the worktree by OpenCode permission rules and the harness write-scope check.",
  "Agents cannot run a shell directly; commands go through the harness.",
];

const READABLE_SECRETS = "Files readable by your user account, including secrets outside the worktree, are readable by commands.";
const NETWORK_NOT_LIMITED = "Network access is not limited.";

const GUARD_PROTECTS = [
  "EF runs commands in a sandbox where it can; some build tools only work outside it.",
  "Inside it, Windows blocks writes and deletes outside the worktree.",
];

const GUARD_NOT_PROTECTED = [
  "Reads by commands are not limited by the guard.",
];

const NO_GUARD_NOT_PROTECTED = [
  "No OS guard is active: a command run by the harness can write or delete files outside its worktree.",
];

export function describeIsolation(input: {
  readonly hardening: HardeningTier;
  readonly guard: IsolationGuard;
}): IsolationDescription {
  const hardened = input.hardening !== "none";
  const guarded = input.guard === "C";
  const protects = [
    ...PROTECTS_ALWAYS,
    ...(guarded ? GUARD_PROTECTS : []),
    ...(hardened ? [`Tier ${input.hardening} hardening is active: commands run inside its OS sandbox.`] : []),
  ];
  // A hardening tier defines its own write and network limits; without one, say exactly what is open.
  const notProtected = hardened
    ? [`Network and read limits are only what Tier ${input.hardening} defines.`, READABLE_SECRETS]
    : [NETWORK_NOT_LIMITED, READABLE_SECRETS, ...(guarded ? GUARD_NOT_PROTECTED : NO_GUARD_NOT_PROTECTED)];
  const parts = ["worktree"];
  if (hardened) parts.push(`Tier ${input.hardening} hardening`);
  if (guarded) parts.push("low-integrity guard");
  const label = hardened || guarded ? parts.join(" + ") : "worktree (no guard)";
  return {
    isolation: "worktree",
    guard: input.guard,
    hardening: input.hardening,
    label,
    note: `${protects.join(" ")} Not protected: ${notProtected.join(" ")}`,
    protects,
    notProtected,
  };
}
