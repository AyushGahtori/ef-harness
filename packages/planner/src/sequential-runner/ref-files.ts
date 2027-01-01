/**
 * Which commit a branch or HEAD is at, read from git's own files. A build asks this about fifty times, and starting
 * git takes 40 to 60 ms on Windows. Only the plain case is answered here. Anything else is null and git is asked: a ref
 * that is missing or unusual, a name that could mean two things, another ref storage, a repository named by environment.
 */
import fs from "node:fs";
import path from "node:path";

const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const NAME = /^(?!.*(?:\.\.|\/\/|\/\.|\.lock(?:\/|$)))[A-Za-z0-9_][A-Za-z0-9._/-]*[A-Za-z0-9_-]$/;
const NAMED_BY_ENV = ["GIT_DIR", "GIT_COMMON_DIR", "GIT_WORK_TREE", "GIT_NAMESPACE", "GIT_OBJECT_DIRECTORY"];

function read(file: string): string | null {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

/** This worktree's git folder and the one all worktrees share, when `cwd` is the top of a worktree. */
function gitFolders(cwd: string): { readonly own: string; readonly common: string } | null {
  let own = path.join(cwd, ".git");
  const stat = fs.statSync(own, { throwIfNoEntry: false });
  if (stat?.isFile()) {
    const target = /^gitdir: (.+?)\r?\n?$/.exec(read(own) ?? "")?.[1];
    if (target === undefined) return null;
    own = path.resolve(cwd, target);
  } else if (!stat?.isDirectory()) return null;
  const shared = read(path.join(own, "commondir"))?.trim();
  const common = shared ? path.resolve(own, shared) : own;
  return fs.existsSync(path.join(common, "reftable")) ? null : { own, common };
}

/** What `git rev-parse` prints for `args`, or null when git itself has to say. */
export function revFromFiles(cwd: string, args: readonly string[], env: NodeJS.ProcessEnv = process.env): string | null {
  if (args[0] !== "rev-parse" || NAMED_BY_ENV.some((name) => env[name])) return null;
  const asked = args[args.length - 1]!;
  if (args.length < 2 || args.slice(1, -1).some((flag) => flag !== "--verify" && flag !== "--quiet" && flag !== "-q")) return null;
  const peel = asked.endsWith("^{commit}");
  const name = peel ? asked.slice(0, -"^{commit}".length) : asked;
  if (!NAME.test(name) || /^[0-9a-f]{4,64}$/.test(name)) return null;
  try {
    const git = gitFolders(cwd);
    if (git === null) return null;
    let sha: string | null = null;
    let ref: string | null = name;
    if (name === "HEAD") {
      const head = read(path.join(git.own, "HEAD"))?.trim() ?? "";
      if (SHA.test(head)) sha = head;
      ref = /^ref: (refs\/heads\/\S+)$/.exec(head)?.[1] ?? null;
    }
    if (sha === null) {
      if (ref === null || !NAME.test(ref)) return null;
      // Loose first, then packed, as git does: packing writes the packed file before it removes the loose one.
      const full = ref.startsWith("refs/heads/") ? ref : `refs/heads/${ref}`;
      const loose = read(path.join(git.common, full))?.trim() ?? null;
      const packed = read(path.join(git.common, "packed-refs")) ?? "";
      if (full !== ref) {
        // Git tries these before a branch of that name.
        for (const other of [ref, `refs/${ref}`, `refs/tags/${ref}`]) {
          if (fs.existsSync(path.join(git.own, other)) || fs.existsSync(path.join(git.common, other)) || packed.includes(` ${other}\n`)) return null;
        }
      }
      sha = loose ?? packed.split("\n").find((line) => line.endsWith(` ${full}`))?.split(" ")[0] ?? null;
    }
    if (sha === null || !SHA.test(sha)) return null;
    // `^{commit}` also promises the commit is there. A packed one is left to git.
    if (peel && !fs.existsSync(path.join(git.common, "objects", sha.slice(0, 2), sha.slice(2)))) return null;
    return `${sha}\n`;
  } catch {
    return null;
  }
}

/** The branch checked out in `cwd`, or null when git itself has to say. */
export function branchFromFiles(cwd: string, env: NodeJS.ProcessEnv = process.env): string | null {
  if (NAMED_BY_ENV.some((name) => env[name])) return null;
  const git = gitFolders(cwd);
  const branch = git === null ? undefined : /^ref: refs\/heads\/(\S+)\r?\n?$/.exec(read(path.join(git.own, "HEAD")) ?? "")?.[1];
  return branch !== undefined && NAME.test(branch) ? branch : null;
}

/** True when no branch of this name exists. False also means "not sure": then git is asked. */
export function noSuchBranch(cwd: string, branch: string, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!NAME.test(branch) || NAMED_BY_ENV.some((name) => env[name])) return false;
  const git = gitFolders(cwd);
  if (git === null || fs.existsSync(path.join(git.common, "refs", "heads", branch))) return false;
  const packed = path.join(git.common, "packed-refs");
  return !fs.existsSync(packed) || read(packed)?.includes(` refs/heads/${branch}\n`) === false;
}
