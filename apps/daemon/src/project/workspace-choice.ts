import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { l0Scan } from "@ef-harness/brownfield";
import { canonicalProjectPath } from "@ef-harness/db";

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

/**
 * A subfolder project is never created inside the home folder or a drive root: those are not one project's folder. Throws
 * the message the owner sees; the caller creates nothing.
 */
export function refuseSubfolderIn(folder: string, home: string = os.homedir()): void {
  if (isSystemFolder(folder)) {
    throw new Error("Pick a project folder, not a system folder.");
  }
  if (!l0Scan.isTooBroadToScan(folder, home)) return;
  const isRoot = path.resolve(folder) === path.parse(path.resolve(folder)).root;
  throw new Error(isRoot ? "Pick a project folder, not a drive root." : "Pick a project folder, not your home folder.");
}

/** Whether two paths name the same folder, including case, a short 8.3 name, and a junction. */
export function sameFolder(left: string, right: string): boolean {
  try {
    return canonicalProjectPath(left) === canonicalProjectPath(right);
  } catch {
    const a = path.resolve(left);
    const b = path.resolve(right);
    return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
  }
}

/** A `\\\\server\\share` address. npm and pnpm scripts cannot run in one (they start in the Windows folder instead). */
export function isNetworkAddress(folder: string): boolean {
  return /^\\\\(?![?.]\\)/.test(folder) || /^\/\/[^/?.]/.test(folder);
}

export const NETWORK_ADDRESS_REFUSED =
  "EF cannot build in a network address (one that starts with \\\\). Copy the project into a folder on this PC, for example in Documents, or give the share a drive letter and open it from there.";

/** Windows system directories are not a place to create a project subfolder. */
function isSystemFolder(folder: string): boolean {
  if (process.platform !== "win32") return false;
  const resolved = path.resolve(folder);
  const { root } = path.parse(resolved);
  const names = ["windows", "program files", "program files (x86)", "programdata"];
  const lower = resolved.toLowerCase();
  return names.some((name) => {
    const base = path.join(root, name).toLowerCase();
    return lower === base || lower.startsWith(`${base}\\`);
  });
}
