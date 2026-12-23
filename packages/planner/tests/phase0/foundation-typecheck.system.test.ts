import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { filesForTask } from "../../src/phase0/foundation-files.js";

let root = "";
afterEach(() => rmSync(root, { recursive: true, force: true }));

function write(relative: string, text: string): void {
  const file = path.join(root, ...relative.split("/"));
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text, "utf8");
}

describe("the generated typecheck script", () => {
  it("runs the installed compiler and passes its answer on", () => {
    root = mkdtempSync(path.join(tmpdir(), "ef-p0-tsc-"));
    write("scripts/phase0/typecheck.mjs", filesForTask("P0.1", "web_saas")["scripts/phase0/typecheck.mjs"] ?? "");
    // A stand-in compiler where an install puts the real one; its `.bin` shim is a .cmd on Windows.
    write("node_modules/typescript/bin/tsc", 'process.stdout.write("tsc " + process.argv.slice(2).join(" ")); process.exit(Number(process.env.TSC_EXIT ?? 0));\n');
    write("node_modules/.bin/tsc.cmd", "@exit /b 1\r\n");
    const run = (code: string) =>
      spawnSync(process.execPath, ["scripts/phase0/typecheck.mjs"], { cwd: root, encoding: "utf8", env: { ...process.env, TSC_EXIT: code } });
    const passed = run("0");
    expect(passed.stdout).toBe("tsc --noEmit");
    expect(passed.status).toBe(0);
    expect(run("2").status).toBe(2);
  });
});
