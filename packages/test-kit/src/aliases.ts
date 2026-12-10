// Maps every @ef-harness/* workspace package and app to its source entry, so tests run against src and never need a
// dist rebuild. The workspace is discovered by reading each package.json; nothing is listed by hand.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export interface WorkspaceAlias {
  readonly find: RegExp;
  readonly replacement: string;
}

export interface WorkspacePackage {
  /** The package name, for example `@ef-harness/shared-contracts`. */
  readonly name: string;
  /** Absolute folder of the package. */
  readonly dir: string;
  /** Absolute path of `src/index.ts`, the entry every alias points at. */
  readonly entry: string;
}

/** Folders that hold workspace packages (pnpm-workspace.yaml). `packages/*` and `apps/*` hold one package per subfolder. */
const NESTED_ROOTS = ["packages", "apps"] as const;
const SINGLE_ROOTS = ["spikes", "corpus", "benchmarks", "tests/e2e"] as const;

export function repoRoot(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
}

function readName(dir: string): string | null {
  const file = path.join(dir, "package.json");
  if (!fs.existsSync(file)) return null;
  const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as { name?: unknown };
  return typeof parsed.name === "string" && parsed.name.startsWith("@ef-harness/") ? parsed.name : null;
}

/** Every `@ef-harness/*` workspace package that has a `src/index.ts`. Packages without one are left out. */
export function discoverWorkspacePackages(root: string = repoRoot()): WorkspacePackage[] {
  const candidates: string[] = [];
  for (const base of NESTED_ROOTS) {
    const parent = path.join(root, base);
    if (!fs.existsSync(parent)) continue;
    for (const entry of fs.readdirSync(parent, { withFileTypes: true })) {
      if (entry.isDirectory()) candidates.push(path.join(parent, entry.name));
    }
  }
  for (const single of SINGLE_ROOTS) candidates.push(path.join(root, single));

  const found: WorkspacePackage[] = [];
  for (const dir of candidates) {
    const name = readName(dir);
    if (name === null) continue;
    const entry = path.join(dir, "src", "index.ts");
    if (!fs.existsSync(entry)) continue;
    found.push({ name, dir, entry });
  }
  return found.sort((a, b) => a.name.localeCompare(b.name));
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}

function posix(file: string): string {
  return file.split(path.sep).join("/");
}

/**
 * Vite aliases for every workspace package. The bare name points at `src/index.ts`; a subpath such as
 * `@ef-harness/shared-contracts/canonical` points at `src/canonical`. Exact names come first.
 */
export function workspaceAliases(root: string = repoRoot()): WorkspaceAlias[] {
  const packages = discoverWorkspacePackages(root);
  const exact: WorkspaceAlias[] = [];
  const subpaths: WorkspaceAlias[] = [];
  for (const pkg of packages) {
    const base = escapeRegExp(pkg.name);
    const src = posix(path.join(pkg.dir, "src"));
    exact.push({ find: new RegExp(`^${base}$`), replacement: posix(pkg.entry) });
    // `dist/x` subpaths (as written in package exports) resolve to the same source file.
    subpaths.push({ find: new RegExp(`^${base}/dist/(.+)$`), replacement: `${src}/$1` });
    subpaths.push({ find: new RegExp(`^${base}/(.+)$`), replacement: `${src}/$1` });
  }
  return [...exact, ...subpaths];
}
