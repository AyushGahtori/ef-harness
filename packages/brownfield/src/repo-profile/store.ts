import {
  REPO_PROFILE_META_KEY,
  REPO_PROFILE_SCHEMA,
  type RepoMode,
  type RepoProfile,
} from "./types.js";

/** The slice of `state.db` meta the profile needs. */
export interface RepoProfileMetaStore {
  getMeta(key: string): string | null;
  setMeta(key: string, value: string): void;
}

const MODES: readonly RepoMode[] = ["greenfield", "brownfield", "semi_built"];

/** Parses stored JSON. Anything that is not a well-formed profile reads as "no profile". */
export function parseRepoProfile(raw: string | null): RepoProfile | null {
  if (!raw) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  if (record.schema !== REPO_PROFILE_SCHEMA) return null;
  if (!MODES.includes(record.mode as RepoMode)) return null;
  if (!Array.isArray(record.observedSubsystems) || !Array.isArray(record.observedNames)) return null;
  return value as RepoProfile;
}

export function readRepoProfile(store: RepoProfileMetaStore): RepoProfile | null {
  return parseRepoProfile(store.getMeta(REPO_PROFILE_META_KEY));
}

export function writeRepoProfile(store: RepoProfileMetaStore, profile: RepoProfile): void {
  store.setMeta(REPO_PROFILE_META_KEY, JSON.stringify(profile));
}

/** True when the planner must treat the repo as existing code rather than an empty folder. */
export function isExistingRepo(profile: RepoProfile | null): profile is RepoProfile {
  return profile !== null && profile.mode !== "greenfield";
}
