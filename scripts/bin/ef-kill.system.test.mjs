// covers: AREA-TOOLING — killProcessTree stops a real process. It starts one, so it is a system test.
import { spawn } from "node:child_process";
import { describe, expect, it } from "vitest";
import { killProcessTree } from "./ef.mjs";

describe("killProcessTree", () => {
  it("stops a real child process by its pid and leaves the test process running", async () => {
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    const exited = new Promise((resolve) => child.once("exit", resolve));
    killProcessTree(child.pid, { platform: "linux" });
    await exited;
    expect(child.killed || child.exitCode !== null || child.signalCode !== null).toBe(true);
  });
});
