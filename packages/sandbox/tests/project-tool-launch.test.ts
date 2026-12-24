// covers: a worker's `tsc` is the project's own compiler, not the one on the computer
import fs from "node:fs";
import path from "node:path";
import { tempDir } from "@ef-harness/test-kit";
import { expect, it } from "vitest";
import { projectToolLaunch } from "../src/harness-run/package-manager.js";

function project(pkg: string, bin: unknown, script: string): string {
  const root = tempDir("ef-own-tool");
  const home = path.join(root, "node_modules", pkg);
  fs.mkdirSync(path.join(home, "bin"), { recursive: true });
  fs.writeFileSync(path.join(home, "package.json"), JSON.stringify({ name: pkg, bin }));
  fs.writeFileSync(path.join(home, "bin", "run"), script);
  return root;
}

it("starts the version the project installed", () => {
  const root = project("typescript", { tsc: "./bin/run" }, "#!/usr/bin/env node\n");
  expect(projectToolLaunch(["tsc", "--noEmit"], root)).toEqual([process.execPath, path.join(root, "node_modules", "typescript", "bin", "run"), "--noEmit"]);
});

it("leaves everything else as it was", () => {
  const root = project("esbuild", { esbuild: "bin/run" }, "\u007fELF");
  expect(projectToolLaunch(["esbuild"], root)).toBeNull();
  expect(projectToolLaunch(["tsc"], root)).toBeNull();
  expect(projectToolLaunch(["node", "x.js"], root)).toBeNull();
});
