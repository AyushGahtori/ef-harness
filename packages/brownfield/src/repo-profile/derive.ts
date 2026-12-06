import fs from "node:fs";
import path from "node:path";
import type { L0ScanResult } from "../l0-scan/types.js";
import {
  BASELINE_NAME_OWNER,
  REPO_PROFILE_SCHEMA,
  type RepoMode,
  type RepoProfile,
  type RepoProfileCommands,
  type RepoProfileName,
  type RepoProfileSubsystem,
} from "./types.js";

const CODE_LANGUAGES = new Set([
  "vue",
  "svelte",
  "typescript",
  "javascript",
  "python",
  "go",
  "rust",
  "java",
  "kotlin",
  "swift",
  "ruby",
  "php",
  "csharp",
  "c",
  "cpp",
]);

const CODE_EXTENSION = /\.(?:tsx?|jsx?|mjs|cjs|py|go|rs|java|kt|swift|rb|php|cs|c|cc|cpp|h|hpp)$/i;
const TEST_FILE = /(?:\.(?:test|spec)\.[a-z]+$|(?:^|\/)(?:tests?|__tests__)\/)/i;

export interface DeriveRepoProfileOptions {
  /** Reads a repo-relative text file. Defaults to the filesystem under `scan.repoRoot`. */
  readonly readText?: (relPath: string) => string | null;
}

function defaultReader(root: string): (relPath: string) => string | null {
  return (relPath) => {
    try {
      return fs.readFileSync(path.join(root, relPath), "utf8");
    } catch {
      return null;
    }
  };
}

function isCodeFile(file: { readonly path: string; readonly language: string; readonly isBinary: boolean }): boolean {
  if (file.isBinary) return false;
  return CODE_LANGUAGES.has(file.language.toLowerCase()) || CODE_EXTENSION.test(file.path);
}

/** Decides the mode. A folder with no source code has nothing to preserve, so it is greenfield. */
export function classifyRepoMode(scan: L0ScanResult): RepoMode {
  const codeFiles = scan.files.filter(isCodeFile);
  if (codeFiles.length === 0) return "greenfield";
  const hasTests =
    scan.files.some((file) => TEST_FILE.test(file.path)) || scan.stack.frameworks.testRunners.length > 0;
  return hasTests ? "brownfield" : "semi_built";
}

function pickScripts(scan: L0ScanResult): Readonly<Record<string, string>> {
  const root = scan.stack.scripts.find((entry) => entry.path === "package.json");
  return (root ?? scan.stack.scripts[0])?.scripts ?? {};
}

function pickPackageManager(scan: L0ScanResult): RepoProfileCommands["packageManager"] {
  for (const hint of scan.stack.packageManagers) {
    if (hint.id === "pnpm" || hint.id === "npm" || hint.id === "yarn" || hint.id === "bun") return hint.id;
  }
  return "npm";
}

function deriveCommands(scan: L0ScanResult): RepoProfileCommands {
  const scripts = pickScripts(scan);
  const pick = (...names: readonly string[]): string | null => {
    for (const name of names) {
      if (typeof scripts[name] === "string" && scripts[name].trim().length > 0) return name;
    }
    return null;
  };
  return {
    packageManager: pickPackageManager(scan),
    typecheck: pick("typecheck", "type-check", "tsc"),
    build: pick("build"),
    lint: pick("lint"),
    test: pick("test"),
  };
}

function deriveSubsystems(scan: L0ScanResult): RepoProfileSubsystem[] {
  const frameworks = scan.stack.frameworks.frameworks.join(",");
  const packages = scan.monorepo.packages.slice(0, 12);
  if (packages.length > 0) {
    return packages.map((pkg, idx) => ({
      id: `brownfield-pkg-${String(idx + 1)}`,
      path: pkg.path,
      level: "L0" as const,
      signature: `l0:${pkg.name}:${pkg.path}:${frameworks}`,
    }));
  }
  return [
    {
      id: "brownfield-root",
      path: ".",
      level: "L0" as const,
      signature: `l0:root:${String(scan.files.length)}:${frameworks}`,
    },
  ];
}

function routeFromAppFile(rel: string): { kind: "http_route" | "page_route"; value: string } | null {
  const match = /^(?:src\/)?app\/(.*?)\/?(page|route)\.(?:tsx?|jsx?|mjs)$/.exec(rel);
  if (!match) return null;
  const segments = (match[1] ?? "")
    .split("/")
    .filter((segment) => segment.length > 0 && !/^\(.*\)$/.test(segment));
  const value = `/${segments.join("/")}`;
  return { kind: match[2] === "route" ? "http_route" : "page_route", value };
}

function routeFromPagesFile(rel: string): { kind: "http_route" | "page_route"; value: string } | null {
  const match = /^(?:src\/)?pages\/(.+?)\.(?:tsx?|jsx?|mjs)$/.exec(rel);
  if (!match) return null;
  const body = match[1] ?? "";
  if (/^_/.test(body.split("/").pop() ?? "")) return null;
  const trimmed = body.replace(/(?:^|\/)index$/, "");
  const value = `/${trimmed}`.replace(/\/+$/, "") || "/";
  return { kind: trimmed.startsWith("api/") || trimmed === "api" ? "http_route" : "page_route", value };
}

function prismaModels(text: string): string[] {
  const names: string[] = [];
  for (const match of text.matchAll(/^\s*model\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{/gm)) {
    if (match[1]) names.push(match[1]);
  }
  return names;
}

function deriveNames(scan: L0ScanResult, readText: (rel: string) => string | null): RepoProfileName[] {
  const names: RepoProfileName[] = [];
  const seen = new Set<string>();
  const add = (kind: RepoProfileName["kind"], value: string): void => {
    const key = `${kind}\u0000${value}`;
    if (seen.has(key)) return;
    seen.add(key);
    names.push({ kind, value, method: null, owner: BASELINE_NAME_OWNER });
  };
  for (const variable of scan.stack.envContract) add("env_var", variable.name);
  for (const file of scan.files) {
    if (file.isBinary) continue;
    const route = routeFromAppFile(file.path) ?? routeFromPagesFile(file.path);
    if (route) add(route.kind, route.value);
  }
  for (const location of scan.stack.schemaLocations) {
    if (location.kind !== "prisma") continue;
    const text = readText(location.path);
    if (!text) continue;
    for (const model of prismaModels(text)) add("db_table", model);
  }
  return names;
}

/** Turns an L0 scan into the profile the rest of the pipeline reads. Pure apart from `readText`. */
export function deriveRepoProfile(scan: L0ScanResult, options: DeriveRepoProfileOptions = {}): RepoProfile {
  const readText = options.readText ?? defaultReader(scan.repoRoot);
  const mode = classifyRepoMode(scan);
  const commands = deriveCommands(scan);
  const hasSchema = scan.stack.schemaLocations.some((item) => item.kind !== "openapi");
  return {
    schema: REPO_PROFILE_SCHEMA,
    mode,
    baselineCommit: scan.headSha,
    scannedAtMs: scan.scannedAtMs,
    capabilities: {
      testRunner: commands.test !== null || scan.stack.frameworks.testRunners.length > 0,
      database: hasSchema || scan.stack.frameworks.orm.length > 0,
      migrations: scan.stack.schemaLocations.some((item) => item.kind === "sql_migrations"),
      envExample: scan.stack.envContract.some((item) => item.source !== "source_ref"),
      baselineGreen: null,
    },
    commands,
    observedSubsystems: mode === "greenfield" ? [] : deriveSubsystems(scan),
    observedNames: mode === "greenfield" ? [] : deriveNames(scan, readText),
  };
}

/** Builds argv for one of the repo's own scripts. `node x.mjs` bodies run directly. */
export function scriptArgv(
  commands: RepoProfileCommands,
  name: string,
  body: string | undefined,
): readonly string[] {
  const trimmed = body?.trim() ?? "";
  if (/^node\s+\S+/.test(trimmed) && !/[&|;<>]/.test(trimmed)) return trimmed.split(/\s+/);
  return [commands.packageManager, "run", name];
}
