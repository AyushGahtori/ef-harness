// covers: launch blocker B2 — Git, npm and pnpm are shipped from a local folder, and a folder that lacks one is refused
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { stageTools } from "./lib/tools-staging.mjs";

const roots = [];
afterAll(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function folder(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-toolstage-"));
  roots.push(root);
  for (const file of files) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), file);
  }
  return root;
}

const FILES = ["git/cmd/git.exe", "git/mingw64/bin/x.dll", "node/node.exe", "node/npm.cmd", "node/node_modules/npm/bin/npm-cli.js", "pnpm/bin/pnpm.cjs"];

describe("shipping the tools", () => {
  it("lays out harnessd/tools and checks each tool runs", () => {
    const harnessd = folder([]);
    const ran = [];
    const versions = stageTools(harnessd, folder(FILES), { run: (_root, tool) => (ran.push(tool), "1.0.0") });
    expect(ran).toEqual(["git", "npm", "pnpm"]);
    expect(versions.pnpm).toBe("1.0.0");
    for (const file of ["git/cmd/git.exe", "git/mingw64/bin/x.dll", "npm/npm.cmd", "npm/node_modules/npm/bin/npm-cli.js", "pnpm/bin/pnpm.cjs"]) {
      expect(fs.existsSync(path.join(harnessd, "tools", file)), file).toBe(true);
    }
    // The runtime is not shipped a second time.
    expect(fs.existsSync(path.join(harnessd, "tools", "npm", "node.exe"))).toBe(false);
    expect(fs.readFileSync(path.join(harnessd, "tools", "pnpm", "pnpm.cmd"), "utf8")).toContain('"%~dp0..\\..\\node.exe" "%~dp0bin\\pnpm.cjs" %*');
  });

  it("refuses a folder without one of the tools and writes nothing", () => {
    for (const missing of ["git/cmd/git.exe", "node/npm.cmd", "pnpm/bin/pnpm.cjs"]) {
      const harnessd = folder([]);
      expect(() => stageTools(harnessd, folder(FILES.filter((file) => file !== missing)), { run: () => "1" })).toThrow(/Tools folder is missing/);
      expect(fs.existsSync(path.join(harnessd, "tools"))).toBe(false);
    }
  });
});
