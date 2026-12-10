import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  META_EXISTING_CODE,
  readExistingCodeSnapshot,
  readTopLevelEntries,
} from "../../src/discovery/discovery-existing-code.js";
import type { ActiveProjectRuntime } from "../../src/project/project-runtime.js";

/** A stand-in for the project state db: just the meta store the question uses. */
function fakeRuntime(workspaceDir: string): { runtime: ActiveProjectRuntime; meta: Map<string, string> } {
  const meta = new Map<string, string>();
  const stateDb = {
    getMeta: (key: string) => meta.get(key) ?? null,
    setMeta: (key: string, value: string) => {
      meta.set(key, value);
    },
  };
  return { runtime: { workspaceDir, stateDb, workItemId: "w-1" } as unknown as ActiveProjectRuntime, meta };
}

let root: string;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "ef-existing-code-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("the folder listing taken at open (E6)", () => {
  it("lists top-level entries only, skipping EF's own markers and the project subfolder", () => {
    const chosen = path.join(root, "chosen");
    const project = path.join(chosen, "my-app");
    mkdirSync(path.join(chosen, "legacy-site"), { recursive: true });
    mkdirSync(path.join(project, ".ef-harness"), { recursive: true });
    writeFileSync(path.join(chosen, "readme.txt"), "hi");
    writeFileSync(path.join(chosen, ".ef-harness-note"), "not a marker");
    writeFileSync(path.join(chosen, "legacy-site", "deep.html"), "no recursion");
    expect(readTopLevelEntries(chosen, project)).toEqual([".ef-harness-note", "legacy-site", "readme.txt"]);
  });

  it("an empty folder lists nothing, and a missing folder lists nothing", () => {
    const empty = path.join(root, "empty");
    mkdirSync(empty);
    expect(readTopLevelEntries(empty, path.join(empty, "p"))).toEqual([]);
    expect(readTopLevelEntries(path.join(root, "missing"), path.join(root, "missing", "p"))).toEqual([]);
  });

  it("the listing is taken once: files written later do not make the folder crowded", () => {
    const { runtime, meta } = fakeRuntime(path.join(root, "empty-project"));
    mkdirSync(path.join(root, "empty-project"));
    const first = readExistingCodeSnapshot(runtime);
    expect(first.state.entries).toEqual([]);
    writeFileSync(path.join(root, "empty-project", "generated.ts"), "export {};");
    const second = readExistingCodeSnapshot(runtime);
    expect(second.state.entries).toEqual([]);
    expect(meta.has(META_EXISTING_CODE)).toBe(true);
  });

  it("uses the recorded chosen folder when the project record names one", () => {
    const chosen = path.join(root, "chosen");
    mkdirSync(chosen);
    writeFileSync(path.join(chosen, "old.txt"), "x");
    const { runtime, meta } = fakeRuntime(path.join(chosen, "my-app"));
    meta.set("discovery_chosen_folder", chosen);
    const snapshot = readExistingCodeSnapshot(runtime);
    expect(snapshot.folder).toBe(chosen);
    expect(snapshot.state.entries).toEqual(["old.txt"]);
  });
});
