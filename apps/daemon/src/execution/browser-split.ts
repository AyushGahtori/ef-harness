/**
 * In a Vite app the pages run in the browser and must not reach server code, however many files are in between. A small
 * reader of import lines: no build, no model. What it cannot resolve (an alias, a generated file) is no finding.
 */
import fs from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import { repoProfile } from "@ef-harness/brownfield";
import type { ProjectStateDb } from "@ef-harness/db";

const SERVER_PACKAGES = new Set(["better-sqlite3", "sqlite3", "pg", "mysql2", "mongodb", "argon2", "bcrypt", "express", "fastify", "nodemailer", "ioredis", "redis", "dotenv", "@prisma/client"]);
const BROWSER = /^src\/(?:features\/[^/]+\/ui\/.*\.[jt]sx?|.*\.[jt]sx)$/;

interface Link {
  readonly to: string;
  /** The names taken; empty when all of the module is. */
  readonly names: readonly string[];
  readonly passesOn: boolean;
}

/** What a file loads when it runs: imports and re-exports, without those of types only. */
function links(source: string): Link[] {
  const text = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const out: Link[] = [];
  for (const [, keyword, typeOnly, clause, to] of text.matchAll(/\b(import|export)\s+(type\s+)?([\w$*{}\s,]+?)\s+from\s*["']([^"']+)["']/g)) {
    if (typeOnly) continue;
    const braces = /\{([^}]*)\}/.exec(clause!);
    const names = (braces?.[1] ?? "").split(",").map((part) => part.trim()).filter((part) => part !== "");
    // `import { type A, type B }` takes nothing that runs.
    if (names.length > 0 && names.every((name) => name.startsWith("type ")) && clause!.trim().startsWith("{")) continue;
    out.push({ to: to!, names: names.filter((name) => !name.startsWith("type ")).map((name) => name.split(/\s+as\s+/)[0]!), passesOn: keyword === "export" });
  }
  for (const [, to] of text.matchAll(/(?:^|;)\s*import\s*["']([^"']+)["']/gm)) out.push({ to: to!, names: [], passesOn: false });
  for (const [, to] of text.matchAll(/(?<!typeof )\bimport\s*\(\s*["']([^"']+)["']/g)) out.push({ to: to!, names: [], passesOn: false });
  return out;
}

const serverOnly = (specifier: string): boolean =>
  specifier.startsWith("node:") || builtinModules.includes(specifier.split("/")[0]!) || SERVER_PACKAGES.has(specifier);

/** The file of the app a relative import means, or null. */
function resolve(root: string, from: string, specifier: string): string | null {
  if (!specifier.startsWith(".")) return null;
  const base = path.posix.join(path.posix.dirname(from), specifier);
  const bare = base.replace(/\.[cm]?jsx?$/, "");
  const found = [base, `${bare}.ts`, `${bare}.tsx`, `${base}.js`, `${base}.jsx`, `${base}/index.ts`, `${base}/index.tsx`].find(
    (file) => /\.[cm]?[jt]sx?$/.test(file) && fs.statSync(path.join(root, file), { throwIfNoEntry: false })?.isFile() === true,
  );
  return found ?? null;
}

function filesUnder(root: string, folder: string): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(path.join(root, folder), { withFileTypes: true });
  } catch {
    return [];
  }
  return entries.flatMap((entry) => (entry.isDirectory() ? (entry.name === "node_modules" ? [] : filesUnder(root, `${folder}/${entry.name}`)) : [`${folder}/${entry.name}`]));
}

function viteApp(root: string): boolean {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    const all = { ...manifest.dependencies, ...manifest.devDependencies };
    return "vite" in all && !("next" in all);
  } catch {
    return false;
  }
}

/**
 * One line per page that reaches server code, naming the chain and what to import instead; "" when none does. With
 * `changed`, only chains that go through one of those files.
 */
export function browserLeaks(root: string, changed: readonly string[] | null = null): string {
  if (!viteApp(root)) return "";
  const read = new Map<string, Link[]>();
  const linksOf = (file: string): Link[] => {
    if (!read.has(file)) read.set(file, links(fs.readFileSync(path.join(root, file), "utf8")));
    return read.get(file)!;
  };
  /** The files from `file` to a server module, or null. */
  const chain = (file: string, seen: Set<string>): string[] | null => {
    seen.add(file);
    for (const link of linksOf(file)) {
      if (serverOnly(link.to)) return [file, link.to];
      const next = resolve(root, file, link.to);
      const rest = next === null || seen.has(next) ? null : chain(next, seen);
      if (rest !== null) return [file, ...rest];
    }
    return null;
  };
  /** The file that itself has a name a module hands on. */
  const origin = (file: string, name: string, seen = new Set<string>()): string | null => {
    if (new RegExp(`\\bexport\\s+(?:default\\s+)?(?:async\\s+)?(?:function\\*?|const|let|var|class|enum)\\s+${name}\\b`).test(fs.readFileSync(path.join(root, file), "utf8"))) return file;
    seen.add(file);
    for (const link of linksOf(file)) {
      const next = link.passesOn && (link.names.length === 0 || link.names.includes(name)) ? resolve(root, file, link.to) : null;
      const found = next === null || seen.has(next) ? null : origin(next, name, seen);
      if (found !== null) return found;
    }
    return null;
  };
  const short = (file: string, index: number): string =>
    !file.startsWith("src/") ? file : index === 0 || /\/index\.[jt]sx?$/.test(file) ? file.split("/").slice(index === 0 ? -1 : -2).join("/") : path.posix.basename(file);

  const found: string[] = [];
  for (const page of filesUnder(root, "src").filter((file) => BROWSER.test(file) && !/\.(?:test|spec|d)\.[jt]sx?$/.test(file))) {
    const way = chain(page, new Set());
    if (way === null || (changed !== null && !way.some((file) => changed.includes(file)))) continue;
    const first = way.length > 2 ? linksOf(page).find((link) => resolve(root, page, link.to) === way[1]) : undefined;
    const better = (first?.names ?? []).map((name) => {
      const file = origin(way[1]!, name);
      return file !== null && file !== way[1] && chain(file, new Set()) === null ? `import { ${name} } from ${file}` : `move ${name} into a file of its own that imports no server code`;
    });
    found.push(
      `${way.map(short).join(" -> ")}: ${page} runs in the browser and this pulls server code into it. ${better.length > 0 ? `Instead: ${better.join("; ")}.` : "Ask the server through its /api route, or move what both sides need into a file of its own."}`,
    );
  }
  return found.slice(0, 20).join("\n");
}

/** The same for a task's tree or the finished app. An existing repository has its own way, so nothing is said there. */
export function browserProblems(stateDb: ProjectStateDb, root: string, changed: readonly string[] | null = null): string {
  return repoProfile.isExistingRepo(repoProfile.readRepoProfile(stateDb)) ? "" : browserLeaks(root, changed);
}
