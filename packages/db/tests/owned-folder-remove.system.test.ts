// A folder another process still stands in is removed once that process is gone. Only Windows refuses to delete it
// meanwhile, and Node 24 does not retry that by itself.
import { spawn } from "node:child_process";
import fs from "node:fs";
import { tempDir } from "@ef-harness/test-kit";
import { describe, expect, it } from "vitest";
import { removeSync } from "../src/owned-folder.js";

describe("removeSync", () => {
  it("waits for a process that holds the folder for a moment", async () => {
    const folder = tempDir("held");
    const holder = spawn(process.execPath, ["-e", "process.stdout.write('up'); setTimeout(() => {}, 1000)"], { cwd: folder, stdio: ["ignore", "pipe", "ignore"] });
    await new Promise((resolve) => holder.stdout.once("data", resolve));
    removeSync(folder);
    expect(fs.existsSync(folder)).toBe(false);
  });
});
