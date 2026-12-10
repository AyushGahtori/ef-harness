import fs from "node:fs";
import path from "node:path";

/**
 * Where a project lives when it is created or first opened (owner decision): an empty folder is used as it is; a folder
 * with other entries gets its own subfolder, so EF never writes into, scans, or indexes a folder full of someone else's
 * files. Existing projects keep their workspace. Opening a folder only lists its top level, and never recurses.
 */
const IGNORED_ENTRIES: ReadonlySet<string> = new Set([".ef-harness", ".git"]);

/** A top-level listing stops after this many entries. A folder that is larger than this is crowded. */
export const WORKSPACE_LISTING_MAX_ENTRIES = 500;

/** The subfolder name when no project title is known yet. */
export const DEFAULT_SUBFOLDER_SLUG = "ef-project";

export type WorkspaceKind = "empty" | "crowded";

/**
 * Classifies a folder from its top level alone (no recursion). A missing folder is empty. Reads at most
 * WORKSPACE_LISTING_MAX_ENTRIES entries and stops at the first one that is not ignored.
 */
export function classifyWorkspace(dir: string): WorkspaceKind {
  let handle: fs.Dir;
  try {
    handle = fs.opendirSync(dir);
  } catch {
    return "empty";
  }
  try {
    let seen = 0;
    for (let entry = handle.readSync(); entry !== null; entry = handle.readSync()) {
      if (!IGNORED_ENTRIES.has(entry.name)) return "crowded";
      seen += 1;
      if (seen >= WORKSPACE_LISTING_MAX_ENTRIES) return "crowded";
    }
    return "empty";
  } finally {
    handle.closeSync();
  }
}

/** A lowercase, hyphenated folder name from a project title; the default when nothing usable is left. */
export function slugForTitle(title: string | null | undefined): string {
  const slug = (title ?? "")
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/, "");
  return slug.length > 0 ? slug : DEFAULT_SUBFOLDER_SLUG;
}

/** `<folder>/<slug>`, then `<folder>/<slug>-2`, `-3` and so on, for the first name nothing occupies. */
export function allocateSubfolder(folder: string, slug: string, isTaken: (candidate: string) => boolean = (c) => fs.existsSync(c)): string {
  for (let n = 1; n < 10_000; n += 1) {
    const candidate = path.join(folder, n === 1 ? slug : `${slug}-${String(n)}`);
    if (!isTaken(candidate)) return candidate;
  }
  throw new Error(`no free subfolder name under ${folder}`);
}

/** Whether two paths name the same folder (Windows paths compare without case). */
export function sameFolder(left: string, right: string): boolean {
  const a = path.resolve(left);
  const b = path.resolve(right);
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}
