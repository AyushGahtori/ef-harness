import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { packagesMissing } from "../../src/execution/browser-check.js";
import { LocalPhase0RecipeGenerator } from "../../../../packages/planner/src/phase0/catalog.js";
import { filesForTask } from "../../../../packages/planner/src/phase0/foundation-files.js";
import { canonicalLockfile, isCanonicalLockfile, mergePackageDependencies } from "../../../../packages/planner/src/phase0/lockfile.js";
import { stackOverviewOf } from "../../src/execution/stack-overview.js";

const manifest = (stack: string) =>
  JSON.parse(filesForTask("P0.1", "web_saas", stack)["package.json"] ?? "{}") as {
    dependencies: Record<string, string>;
    devDependencies: Record<string, string>;
  };

describe("initialise step", () => {
  it("installs the stack the architecture chose", () => {
    const pkg = manifest("Shop\nFrontend: Next.js 15 with Tailwind\nAuth: Firebase\nTests: Vitest");
    expect(Object.keys(pkg.dependencies)).toEqual(expect.arrayContaining(["next", "react", "tailwindcss", "firebase"]));
    expect(Object.keys(pkg.devDependencies)).toEqual(expect.arrayContaining(["typescript", "vitest"]));
  });

  it("does not add Next.js because a decision says the word next", () => {
    expect(manifest("The next step after checkout is email. Plain Node server.").dependencies).not.toHaveProperty("next");
  });

  it("gives a React app its starter page when only the stack list says React", () => {
    const rows = (sql: string) => (sql.includes("'stack'") ? [{ title: "React", version: "18" }] : []);
    const overview = stackOverviewOf({ writer: { all: rows } } as never, "Todo", "web_saas");
    expect(filesForTask("P0.1", "web_saas", overview)).toHaveProperty("index.html");
  });

  it("lets the first setup write every file its starter has", () => {
    for (const stack of ["React 18, Vite 5", "HTML 5"]) {
      const scope = new LocalPhase0RecipeGenerator(stack).generate({ projectKind: "web_saas" }).recipes[0]!.writeScope;
      expect(scope).toEqual(expect.arrayContaining(Object.keys(filesForTask("P0.1", "web_saas", stack))));
    }
  });

  it("writes a JSX file only where the compiler settings can read JSX", () => {
    expect(filesForTask("P0.8", "web_saas", "React 18")).toHaveProperty(["src/preview/PreviewLabel.tsx"]);
    expect(filesForTask("P0.8", "web_saas", "HTML 5")).not.toHaveProperty(["src/preview/PreviewLabel.tsx"]);
  });

  it("gives a plain HTML app a page to open, and a server app none", () => {
    expect(filesForTask("P0.1", "web_saas", "HTML 5\nJavaScript ES2022")).toHaveProperty("index.html");
    expect(filesForTask("P0.1", "web_saas", "HTML 5\nExpress 4")).not.toHaveProperty("index.html");
  });
});

describe("the first setup's install step", () => {
  it("keeps the starter's own packages, and its stand-in lockfile is not taken for a real one", () => {
    const starter = filesForTask("P0.1", "web_saas", "React 18, Vite 5")["package.json"]!;
    expect(Object.keys((JSON.parse(mergePackageDependencies(starter, {})) as { dependencies: object }).dependencies)).toEqual(["react", "react-dom"]);
    expect(isCanonicalLockfile(canonicalLockfile([]))).toBe(true);
    expect(isCanonicalLockfile("lockfileVersion: '9.0'\n\nsettings:\n  autoInstallPeers: true\n")).toBe(false);
  });
});

describe("opening a finished page", () => {
  it("does not wait for check tools to open plain files, and does wait for what the page imports", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-plain-"));
    const write = (pkg: object) => fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify(pkg));
    try {
      fs.writeFileSync(path.join(dir, "index.html"), "<h1>Hi</h1>");
      // On disk, so nothing asks git for it.
      fs.mkdirSync(path.join(dir, ".ef"));
      fs.writeFileSync(path.join(dir, ".ef", "project.yaml"), "packageManager: pnpm\n");
      write({ devDependencies: { typescript: "^5" } });
      expect(packagesMissing(dir)).toBe(false);
      write({ dependencies: { react: "^18" } });
      expect(packagesMissing(dir)).toBe(true);
      write({ scripts: { dev: "vite" }, devDependencies: { vite: "^5" } });
      expect(packagesMissing(dir)).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
