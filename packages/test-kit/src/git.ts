// Real git repositories for the system tier. Each shape is built once (system-global-setup.ts) and copied per test,
// which takes milliseconds. Fast tests never call this: they use fakes.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { inject } from "vitest";
import { tempDir } from "./temp.js";

export const GIT_SHAPES = ["empty", "one-commit", "node-app", "brownfield-broken-test", "conflict-pair"] as const;
export type GitShape = (typeof GIT_SHAPES)[number];

declare module "vitest" {
  export interface ProvidedContext {
    /** Set by system-global-setup.ts: the folder holding one template per git shape. */
    efhGitTemplates: { readonly root: string } | undefined;
  }
}

export interface GitRepo {
  /** The copied repository folder (inside a temp folder that the kit removes after the test). */
  readonly dir: string;
  /** Runs git in the repository and returns trimmed stdout. Throws with stderr when git fails. */
  git(...args: string[]): string;
}

const GIT_IDENTITY = [
  "-c",
  "user.name=efh-test",
  "-c",
  "user.email=efh-test@example.invalid",
  "-c",
  "commit.gpgsign=false",
  "-c",
  "init.defaultBranch=main",
  "-c",
  "core.autocrlf=false",
];

/** Runs git with a fixed identity, so templates do not depend on the machine's git config. */
export function runGit(cwd: string, args: readonly string[]): string {
  const result = spawnSync("git", [...GIT_IDENTITY, ...args], { cwd, encoding: "utf8", windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed in ${cwd}: ${(result.stderr ?? "").trim()}`);
  }
  return (result.stdout ?? "").trim();
}

function write(dir: string, file: string, text: string): void {
  const full = path.join(dir, file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, text);
}

const NODE_APP_FILES: Record<string, string> = {
  "package.json": `${JSON.stringify({ name: "node-app", version: "1.0.0", type: "module", scripts: { test: "node --test" } }, null, 2)}\n`,
  "src/add.js": "export function add(a, b) {\n  return a + b;\n}\n",
  "test/add.test.js":
    "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { add } from '../src/add.js';\n\ntest('adds', () => {\n  assert.equal(add(1, 2), 3);\n});\n",
};

const BROKEN_TEST = "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\n\ntest('fails on purpose', () => {\n  assert.equal(1, 2);\n});\n";

/** Writes one shape into `dir` (an empty folder) and commits it. */
export function buildGitTemplate(shape: GitShape, dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
  runGit(dir, ["init", "-q"]);
  switch (shape) {
    case "empty":
      return;
    case "one-commit":
      write(dir, "README.md", "one commit\n");
      break;
    case "node-app":
      for (const [file, text] of Object.entries(NODE_APP_FILES)) write(dir, file, text);
      write(dir, "test/broken.test.js", BROKEN_TEST);
      break;
    case "brownfield-broken-test":
      // An existing repo whose only test fails: the brownfield baseline must record the failure, not hide it.
      write(dir, "package.json", NODE_APP_FILES["package.json"] ?? "");
      write(dir, "src/add.js", NODE_APP_FILES["src/add.js"] ?? "");
      write(dir, "test/broken.test.js", BROKEN_TEST);
      break;
    case "conflict-pair":
      write(dir, "shared.txt", "base\n");
      runGit(dir, ["add", "-A"]);
      runGit(dir, ["commit", "-q", "-m", "base"]);
      runGit(dir, ["checkout", "-q", "-b", "feature"]);
      write(dir, "shared.txt", "feature\n");
      runGit(dir, ["add", "-A"]);
      runGit(dir, ["commit", "-q", "-m", "feature change"]);
      runGit(dir, ["checkout", "-q", "main"]);
      write(dir, "shared.txt", "main\n");
      runGit(dir, ["add", "-A"]);
      runGit(dir, ["commit", "-q", "-m", "main change"]);
      return;
  }
  runGit(dir, ["add", "-A"]);
  runGit(dir, ["commit", "-q", "-m", `template ${shape}`]);
}

/**
 * A copy of the `shape` template, in a temp folder that the kit removes after the test. Only callable in the system
 * tier (it reads the templates that system-global-setup.ts provides).
 */
export function gitRepo(shape: GitShape): GitRepo {
  if (!(GIT_SHAPES as readonly string[]).includes(shape)) throw new Error(`gitRepo: unknown shape ${shape}`);
  const templates = inject("efhGitTemplates");
  if (!templates) {
    throw new Error("gitRepo is system tier only: the git templates are provided by system-global-setup.ts (rename the file *.system.test.ts)");
  }
  const source = path.join(templates.root, shape);
  if (!fs.existsSync(source)) throw new Error(`gitRepo: template ${shape} is missing under ${templates.root}`);
  const dir = path.join(tempDir(`git-${shape}`), "repo");
  fs.cpSync(source, dir, { recursive: true });
  return {
    dir,
    git: (...args: string[]) => runGit(dir, args),
  };
}
