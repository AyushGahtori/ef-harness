// The backend's bundles leave the large packages out of a start (apps/daemon/scripts/lazy-packages.mjs).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { tempDir } from "@ef-harness/test-kit";
import { loadEsbuild, REQUIRE_SHIM_BANNER } from "../../apps/daemon/scripts/bundle-daemon.mjs";
import { lazyPackagesPlugin } from "../../apps/daemon/scripts/lazy-packages.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

async function run(source, external) {
  const outfile = path.join(tempDir("lazy"), "out.mjs");
  await loadEsbuild().build({
    stdin: { contents: source, resolveDir: path.join(repoRoot, "apps", "daemon"), loader: "js" },
    bundle: true,
    platform: "node",
    format: "esm",
    outfile,
    logLevel: "silent",
    banner: { js: REQUIRE_SHIM_BANNER },
    plugins: [lazyPackagesPlugin(), ...(external ? [external] : [])],
  });
  return JSON.parse(execFileSync(process.execPath, [outfile], { encoding: "utf8", windowsHide: true }));
}

/** As the daemon's bundle does it: the package stays a file of its own, asked for by its path. */
const outside = {
  name: "outside",
  setup(build) {
    build.onResolve({ filter: /^typescript$/ }, () => ({ path: path.join(fs.realpathSync(path.join(repoRoot, "node_modules", "typescript")), "lib", "typescript.js"), external: true }));
  },
};

describe("large packages in the backend's bundle", () => {
  it("are loaded when first used, not at the start, and then work as before", async () => {
    const seen = await run(
      `import ts from "typescript";
       import module from "node:module";
       const loaded = () => Object.keys(module._cache).some((file) => /typescript\\.js$/.test(file));
       const atStart = loaded();
       const names = Object.keys(ts).length;
       const afterNames = loaded();
       const kind = ts.SyntaxKind[ts.createSourceFile("a.ts", "const a = 1;", ts.ScriptTarget.ES2022).statements[0].kind];
       console.log(JSON.stringify({ atStart, names: names > 1000, afterNames, kind, afterUse: loaded() }));`,
      outside,
    );
    expect(seen).toEqual({ atStart: false, names: true, afterNames: false, kind: "FirstStatement", afterUse: true });
  }, 30_000);

  it("a named import, which the stand-in cannot serve, stops the build and not the running app", async () => {
    await expect(run('import { createProgram } from "typescript"; console.log(createProgram);', outside)).rejects.toThrow(/No matching export/);
    await expect(run('import * as ts from "typescript"; console.log(ts.createProgram);', outside)).rejects.toThrow(/by default import only/);
  }, 30_000);
});
