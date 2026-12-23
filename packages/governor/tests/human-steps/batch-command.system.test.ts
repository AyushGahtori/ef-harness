// covers: AREA-GOVERNOR — a .cmd tool starts from a folder with spaces, and an argument never becomes a second command
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { batchCommandArgs } from "../../src/human-steps/batch-command.js";

it.runIf(process.platform === "win32")("passes every argument through a .cmd file unchanged", () => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ef batch ")), "John Smith (x86) & co");
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "show.mjs"), "console.log(JSON.stringify(process.argv.slice(2)));");
  const tool = path.join(dir, "tool.cmd");
  fs.writeFileSync(tool, `@"${process.execPath}" "%~dp0show.mjs" %*\r\n`);
  const args = ["plain", "two words", "a&echo INJECTED", "x|more", "<in>", "^caret", 'say "hi" & echo INJECTED', "", "C:\\a b\\c.txt"];
  const run = spawnSync(process.env.ComSpec ?? "cmd.exe", batchCommandArgs(tool, args), { encoding: "utf8", windowsVerbatimArguments: true });
  expect(run.stderr).toBe("");
  expect(JSON.parse(run.stdout.trim())).toEqual(args);
});
