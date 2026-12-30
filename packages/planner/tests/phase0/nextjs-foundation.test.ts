// covers: AREA-PLAN — W1.3 Next.js 16 Windows Turbopack-safe Phase 0 foundation files
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { filesForTask, isNextJsStack } from "../../src/phase0/foundation-files.js";
import { verifyWorktreeModulesBoundary } from "../../src/sequential-runner/dependency-population.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("W1.3 Next.js foundation and Turbopack worktree boundary", () => {
  it("emits next.config.mjs with node:sqlite external, isolated distDir, React types, and stack deps", () => {
    const stack = "Next.js 16 App Router, TypeScript, Tailwind CSS, Radix UI, Recharts, node:sqlite";
    expect(isNextJsStack(stack)).toBe(true);
    const files = filesForTask("P0.1", "web_saas", stack);

    expect(files["next.config.mjs"]).toContain('serverExternalPackages: ["node:sqlite"]');
    expect(files["next.config.mjs"]).toContain('process.env.EF_NEXT_DIST_DIR || ".next"');

    const pkg = JSON.parse(files["package.json"] ?? "{}") as {
      scripts: Record<string, string>;
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    expect(pkg.dependencies.next).toBeDefined();
    expect(pkg.dependencies.react).toBeDefined();
    expect(pkg.dependencies.tailwindcss).toBeDefined();
    expect(pkg.dependencies.recharts).toBeDefined();
    expect(pkg.dependencies["@radix-ui/react-dialog"]).toBeDefined();
    expect(pkg.devDependencies["@types/react"]).toBeDefined();
    expect(pkg.devDependencies["@types/react-dom"]).toBeDefined();
    expect(pkg.scripts.build).toBe("next build");
    expect(pkg.scripts.dev).toContain("next dev");

    const tsconfig = JSON.parse(files["tsconfig.json"] ?? "{}") as { compilerOptions: Record<string, unknown> };
    expect(tsconfig.compilerOptions.jsx).toBe("react-jsx");
    expect(tsconfig.compilerOptions.moduleResolution).toBe("bundler");
    expect(tsconfig.compilerOptions.lib).toEqual(["ES2023", "DOM", "DOM.Iterable"]);
  });

  it("verifies worktree node_modules boundary and flags any symlink escaping outside the worktree", () => {
    const wt = fs.mkdtempSync(path.join(os.tmpdir(), "ef-turbopack-wt-"));
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "ef-turbopack-out-"));
    dirs.push(wt, outside);

    fs.mkdirSync(path.join(wt, "node_modules", "next"), { recursive: true });
    fs.writeFileSync(path.join(wt, "node_modules", "next", "index.js"), "export {};\n");
    expect(verifyWorktreeModulesBoundary(wt)).toEqual({ ok: true, escapedLinks: [] });

    // An external junction/symlink triggers the boundary guard (would panic Next.js 16 Turbopack).
    fs.writeFileSync(path.join(outside, "index.js"), "export {};\n");
    fs.symlinkSync(
      outside,
      path.join(wt, "node_modules", "escaped-pkg"),
      process.platform === "win32" ? "junction" : "dir",
    );
    const bad = verifyWorktreeModulesBoundary(wt);
    expect(bad.ok).toBe(false);
    expect(bad.escapedLinks).toEqual([path.join("node_modules", "escaped-pkg")]);
  });
});
