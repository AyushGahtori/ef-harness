// covers: AREA-BROWN — RepoProfile: marks a real existing repo as brownfield and records what it already uses
import { afterEach, describe, expect, it } from "vitest";
import { BrownfieldL0RepoScanner } from "../../src/l0-scan/index.js";
import {
  BASELINE_NAME_OWNER,
  REPO_PROFILE_META_KEY,
  deriveRepoProfile,
  isExistingRepo,
  parseRepoProfile,
  readRepoProfile,
  scriptArgv,
  writeRepoProfile,
  type RepoProfileMetaStore,
} from "../../src/repo-profile/index.js";
import { createDocsOnlyFolder, createExistingKitchenRepo } from "../helpers/existing-repo-fixture.js";

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function memoryMeta(): RepoProfileMetaStore & { readonly raw: Map<string, string> } {
  const raw = new Map<string, string>();
  return {
    raw,
    getMeta: (key) => raw.get(key) ?? null,
    setMeta: (key, value) => void raw.set(key, value),
  };
}

describe("RepoProfile", () => {
  it("marks a real existing repo as brownfield and records what it already uses", () => {
    const fixture = createExistingKitchenRepo({ withTests: true });
    cleanups.push(() => fixture.cleanup());
    const scan = new BrownfieldL0RepoScanner().scan({ repoRoot: fixture.root, useCache: false });
    const profile = deriveRepoProfile(scan);

    expect(profile.mode).toBe("brownfield");
    expect(isExistingRepo(profile)).toBe(true);
    expect(profile.baselineCommit).toBe(fixture.headSha);
    expect(profile.observedSubsystems).toHaveLength(1);
    expect(profile.observedSubsystems[0]?.id).toBe("brownfield-root");

    const names = profile.observedNames.map((item) => `${item.kind} ${item.value}`);
    expect(names).toEqual(
      expect.arrayContaining([
        "page_route /",
        "page_route /dashboard",
        "page_route /login",
        "http_route /api/orders",
        "http_route /api/orders/[id]",
        "db_table User",
        "db_table Order",
        "env_var DATABASE_URL",
        "env_var STRIPE_KEY",
        "env_var SESSION_SECRET",
      ]),
    );
    expect(profile.observedNames.every((item) => item.owner === BASELINE_NAME_OWNER)).toBe(true);

    // Commands come from the repo's own package.json, never invented.
    expect(profile.commands).toMatchObject({ typecheck: "typecheck", build: "build", lint: "lint", test: "test" });
    expect(profile.capabilities).toMatchObject({ testRunner: true, database: true, envExample: true });
  });

  it("calls a repo without any tests semi-built", () => {
    const fixture = createExistingKitchenRepo({ withTests: false });
    cleanups.push(() => fixture.cleanup());
    const scan = new BrownfieldL0RepoScanner().scan({ repoRoot: fixture.root, useCache: false });
    const profile = deriveRepoProfile(scan);
    expect(profile.mode).toBe("semi_built");
    expect(isExistingRepo(profile)).toBe(true);
    expect(profile.commands.test).toBeNull();
    expect(profile.capabilities.testRunner).toBe(false);
  });

  it("treats a folder with no source code as a new project", () => {
    const folder = createDocsOnlyFolder();
    cleanups.push(() => folder.cleanup());
    const scan = new BrownfieldL0RepoScanner().scan({ repoRoot: folder.root, useCache: false });
    const profile = deriveRepoProfile(scan);
    expect(profile.mode).toBe("greenfield");
    expect(isExistingRepo(profile)).toBe(false);
    expect(profile.observedSubsystems).toEqual([]);
    expect(profile.observedNames).toEqual([]);
  });

  it("round-trips through state meta and reads garbage as no profile", () => {
    const fixture = createExistingKitchenRepo({ withTests: true });
    cleanups.push(() => fixture.cleanup());
    const scan = new BrownfieldL0RepoScanner().scan({ repoRoot: fixture.root, useCache: false });
    const profile = deriveRepoProfile(scan);
    const meta = memoryMeta();
    expect(readRepoProfile(meta)).toBeNull();
    writeRepoProfile(meta, profile);
    expect(meta.raw.has(REPO_PROFILE_META_KEY)).toBe(true);
    expect(readRepoProfile(meta)).toEqual(profile);

    expect(parseRepoProfile("not json")).toBeNull();
    expect(parseRepoProfile(JSON.stringify({ schema: "other@9" }))).toBeNull();
    expect(parseRepoProfile(JSON.stringify({ ...profile, mode: "wild" }))).toBeNull();
  });

  it("runs node scripts directly and everything else through the package manager", () => {
    const commands = { packageManager: "pnpm" as const, typecheck: null, build: null, lint: null, test: null };
    expect(scriptArgv(commands, "typecheck", "node scripts/typecheck.mjs")).toEqual(["node", "scripts/typecheck.mjs"]);
    expect(scriptArgv(commands, "build", "next build")).toEqual(["pnpm", "run", "build"]);
    expect(scriptArgv(commands, "test", "node a.mjs && node b.mjs")).toEqual(["pnpm", "run", "test"]);
  });
});
