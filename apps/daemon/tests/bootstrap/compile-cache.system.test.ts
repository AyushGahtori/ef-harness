/**
 * Loading the backend's code is most of its start-up time on Windows, and the kept compiled code halves it. Node writes
 * that only when a process ends by itself; on Windows a stopped backend never does, so the backend writes it once it listens.
 */
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { removeTree, tempDir, uniquePipe } from "@ef-harness/test-kit";

const ENTRY = fileURLToPath(new URL("../../dist/bootstrap/harnessd-main.js", import.meta.url));
let child: ChildProcess | undefined;
let dir: string | undefined;

afterEach(async () => {
  if (child && child.exitCode === null) {
    const gone = new Promise((resolve) => child!.once("exit", resolve));
    child.kill("SIGKILL");
    await gone;
  }
  if (dir) removeTree(dir);
});

describe("the backend's compiled code", () => {
  it("is on disk while the backend still runs, so stopping it loses nothing", async () => {
    dir = tempDir("compile-cache");
    const cache = path.join(dir, "v8");
    // To a file: Node drops these lines on a full pipe.
    const log = path.join(dir, "said.log");
    const out = fs.openSync(log, "w");
    child = spawn(process.execPath, [ENTRY], {
      env: { ...process.env, EF_HARNESS_PROFILE: path.join(dir, "profile"), EF_HARNESS_PIPE: uniquePipe("cc"), NODE_COMPILE_CACHE: cache, EF_HARNESS_PROBE_ON_STARTUP: "0", NODE_DEBUG_NATIVE: "COMPILE_CACHE" },
      stdio: ["ignore", "ignore", out],
      windowsHide: true,
    });
    // Node says what it writes. The line wanted is the one for the backend's own entry file.
    fs.closeSync(out);
    const said = () => fs.readFileSync(log, "utf8");
    // Node 24 names the kind of module before the file, Node 22 does not.
    const written = /writing cache for (?:\w+ )?\S*harnessd-main\.js/;
    const until = Date.now() + 60_000;
    while (!written.test(said()) && Date.now() < until && child.exitCode === null) await new Promise((resolve) => setTimeout(resolve, 200));
    expect(child.exitCode).toBeNull();
    expect(said()).toMatch(written);
  }, 90_000);
});
