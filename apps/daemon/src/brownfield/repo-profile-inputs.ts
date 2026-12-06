import { repoProfile } from "@ef-harness/brownfield";
import type { BrownfieldName, RewriteAuthorization, SynthesisInput } from "@ef-harness/planner";

/**
 * What each stage receives from the one stored RepoProfile. No stage derives these itself, so an
 * existing repo cannot be treated as greenfield by one stage and as existing by another.
 */
export interface ExistingRepoInputs {
  readonly mode: SynthesisInput["mode"];
  readonly observedSubsystems: NonNullable<SynthesisInput["observedSubsystems"]>;
  /** Rewrites the user has authorized through a recorded decision. Empty until triage exists. */
  readonly authorizedRewrites: readonly RewriteAuthorization[];
  readonly brownfieldNames: readonly BrownfieldName[];
}

/** Returns null for greenfield (no profile, or a profile that found no code to preserve). */
export function existingRepoInputs(
  profile: repoProfile.RepoProfile | null,
  authorizedRewrites: readonly RewriteAuthorization[] = [],
): ExistingRepoInputs | null {
  if (!repoProfile.isExistingRepo(profile)) return null;
  return {
    mode: "brownfield",
    observedSubsystems: profile.observedSubsystems.map((item) => ({
      id: item.id,
      path: item.path,
      level: item.level,
      signature: item.signature,
    })),
    authorizedRewrites,
    brownfieldNames: profile.observedNames.map((item) => ({
      kind: item.kind,
      value: item.value,
      owner: item.owner,
      method: item.method,
    })),
  };
}
