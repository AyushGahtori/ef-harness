import { existsSync, readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import type { TaskExportSidecar } from "./sidecar.js";

/**
 * Stage 0, reform 4 (Layer 2, single-branch mode): import checks that need no model and no
 * compiler run. Today this catches the monorepo-hoisting trap: a file imports a package that its
 * own package.json never declares, so it works in the workspace and breaks when built alone.
 */
export interface UndeclaredImport {
  readonly path: string;
  readonly line: number;
  readonly specifier: string;
  /** The packages the manifest does list, so a refusal can say what may be used instead. */
  readonly declared: readonly string[];
  readonly packageName: string;
  /** Repository-relative package.json that should declare it, or "" when none was found. */
  readonly manifest: string;
}

const BUILTINS = new Set(builtinModules.map((name) => name.replace(/^node:/, "")));
const CODE_FILE = /\.(?:[cm]?[jt]sx?)$/;
const IMPORT_PATTERNS = [
  /\bimport\s+(?:type\s+)?(?:[^'";]*?\s+from\s+)?['"]([^'"]+)['"]/g,
  /\bexport\s+(?:type\s+)?(?:\*|\{[^}]*\})(?:\s+as\s+\w+)?\s+from\s+['"]([^'"]+)['"]/g,
  /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g,
  /\brequire\(\s*['"]([^'"]+)['"]\s*\)/g,
];

/** Package name of a bare specifier, or null for relative, absolute, builtin and `#` imports. */
export function bareImportPackage(specifier: string): string | null {
  if (specifier.startsWith(".") || specifier.startsWith("/") || specifier.startsWith("#")) return null;
  if (/^[A-Za-z]:[\\/]/.test(specifier) || /^[a-z]+:/.test(specifier)) return null;
  const parts = specifier.split("/");
  const name = specifier.startsWith("@") ? parts.slice(0, 2).join("/") : (parts[0] ?? "");
  if (name.length === 0 || BUILTINS.has(name)) return null;
  return name;
}

export function importsOf(text: string): { readonly specifier: string; readonly line: number }[] {
  const found: { specifier: string; line: number }[] = [];
  for (const pattern of IMPORT_PATTERNS) {
    pattern.lastIndex = 0;
    for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
      const specifier = match[1] ?? "";
      const line = text.slice(0, match.index).split("\n").length;
      found.push({ specifier, line });
    }
  }
  return found.sort((left, right) => left.line - right.line || left.specifier.localeCompare(right.specifier));
}

/**
 * Finds bare imports in `files` that the nearest package.json (walking up to `root`) does not
 * declare in any dependency section. Dependencies a sidecar requests for that package count as
 * declared, because the kernel adds them when the branch lands.
 */
export function findUndeclaredImports(
  root: string,
  files: readonly { readonly path: string; readonly text: string }[],
  sidecars: readonly TaskExportSidecar[] = [],
): UndeclaredImport[] {
  const manifests = new Map<string, { readonly name: string; readonly declared: ReadonlySet<string> } | null>();
  const requested = new Map<string, Set<string>>();
  for (const sidecar of sidecars) {
    const key = sidecar.packageRoot === "." ? "" : sidecar.packageRoot;
    const set = requested.get(key) ?? new Set<string>();
    for (const dep of sidecar.dependencyRequests) set.add(dep.name);
    requested.set(key, set);
  }
  const out: UndeclaredImport[] = [];
  for (const file of files) {
    const rel = file.path.replaceAll("\\", "/");
    if (!CODE_FILE.test(rel) || rel.endsWith(".d.ts")) continue;
    const manifestDir = nearestManifestDir(root, rel);
    const manifest = manifestDir === null ? null : loadManifest(root, manifestDir, manifests);
    const extra = requested.get(manifestDir ?? "") ?? new Set<string>();
    for (const item of importsOf(file.text)) {
      const name = bareImportPackage(item.specifier);
      if (name === null) continue;
      if (manifest?.name === name || manifest?.declared.has(name) || manifest?.declared.has(`@types/${name}`)) continue;
      if (extra.has(name)) continue;
      out.push({
        path: rel,
        line: item.line,
        specifier: item.specifier,
        declared: [...(manifest?.declared ?? [])].filter((dep) => !dep.startsWith("@types/")).sort(),
        packageName: name,
        manifest: manifestDir === null ? "" : manifestDir.length === 0 ? "package.json" : `${manifestDir}/package.json`,
      });
    }
  }
  return out;
}

function nearestManifestDir(root: string, rel: string): string | null {
  let dir = path.posix.dirname(rel);
  for (;;) {
    const candidate = dir === "." ? "" : dir;
    const full = candidate.length === 0 ? path.join(root, "package.json") : path.join(root, ...candidate.split("/"), "package.json");
    if (existsSync(full)) return candidate;
    if (candidate.length === 0) return null;
    dir = path.posix.dirname(dir);
  }
}

function loadManifest(
  root: string,
  dir: string,
  cache: Map<string, { readonly name: string; readonly declared: ReadonlySet<string> } | null>,
): { readonly name: string; readonly declared: ReadonlySet<string> } | null {
  if (cache.has(dir)) return cache.get(dir) ?? null;
  const full = dir.length === 0 ? path.join(root, "package.json") : path.join(root, ...dir.split("/"), "package.json");
  let value: { readonly name: string; readonly declared: ReadonlySet<string> } | null = null;
  try {
    const parsed = JSON.parse(readFileSync(full, "utf8")) as Record<string, unknown>;
    const declared = new Set<string>();
    for (const section of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
      const map = parsed[section];
      if (map && typeof map === "object" && !Array.isArray(map)) {
        for (const key of Object.keys(map)) declared.add(key);
      }
    }
    value = { name: typeof parsed.name === "string" ? parsed.name : "", declared };
  } catch {
    // An unreadable manifest declares nothing; every bare import under it is reported.
    value = { name: "", declared: new Set<string>() };
  }
  cache.set(dir, value);
  return value;
}
