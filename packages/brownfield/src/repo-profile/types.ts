/**
 * RepoProfile: the one record every stage reads to know whether the project folder already held
 * code when it was opened. It is written once by the brownfield service after the L0 scan and
 * stored in `state.db` meta, so no stage re-derives these facts on its own.
 */

export const REPO_PROFILE_META_KEY = "repo_profile" as const;
export const REPO_PROFILE_SCHEMA = "repo-profile@1" as const;

/** `semi_built` is an existing repo with no tests, i.e. one that still needs finishing. */
export type RepoMode = "greenfield" | "brownfield" | "semi_built";

export interface RepoProfileSubsystem {
  readonly id: string;
  readonly path: string;
  readonly level: "L0" | "L1" | "L2";
  readonly signature: string;
}

export type RepoProfileNameKind = "http_route" | "page_route" | "db_table" | "env_var";

/** A name that already exists in the repo, so a new feature must not claim it again. */
export interface RepoProfileName {
  readonly kind: RepoProfileNameKind;
  readonly value: string;
  readonly method: string | null;
  readonly owner: string;
}

/** Commands taken from the repo's own `package.json`. Never invented. */
export interface RepoProfileCommands {
  readonly packageManager: "pnpm" | "npm" | "yarn" | "bun";
  readonly typecheck: string | null;
  readonly build: string | null;
  readonly lint: string | null;
  readonly test: string | null;
}

export interface RepoProfileCapabilities {
  readonly testRunner: boolean;
  readonly database: boolean;
  readonly migrations: boolean;
  readonly envExample: boolean;
  readonly baselineGreen: boolean | null;
}

export interface RepoProfile {
  readonly schema: typeof REPO_PROFILE_SCHEMA;
  readonly mode: RepoMode;
  readonly baselineCommit: string | null;
  readonly scannedAtMs: number;
  readonly capabilities: RepoProfileCapabilities;
  readonly commands: RepoProfileCommands;
  readonly observedSubsystems: readonly RepoProfileSubsystem[];
  readonly observedNames: readonly RepoProfileName[];
}

export const BASELINE_NAME_OWNER = "brownfield:baseline" as const;
