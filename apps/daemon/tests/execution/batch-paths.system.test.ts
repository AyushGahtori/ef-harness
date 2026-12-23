// covers: AREA-WINDOWS — a command-line tool under a folder with spaces or "&" starts, and an argument never runs a second command
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "@ef-harness/test-kit";
import { opencode } from "@ef-harness/runtime-adapters";
import { buildSafeSpawnCommand } from "../../src/connections/cli-command-catalog.js";
import { claudeSpawner, resolveCliInvocation } from "../../src/execution/foreign-runtime-registry.js";
import { resolveCommandInvocation } from "../../src/execution/opencode-windows.js";

/** A shim like npm's: it finds its script beside itself and hands the arguments to Node. */
function shim(folder: string): string {
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, "tool.js"), "console.log(JSON.stringify(process.argv.slice(2)));\n");
  const file = path.join(folder, "ef-spaced-tool.cmd");
  fs.writeFileSync(file, `@"${process.execPath}" "%~dp0tool.js" %*\r\n`);
  return file;
}

function run(invoked: ReturnType<typeof opencode.commandForBinary>, env = process.env): string[] {
  const result = spawnSync(invoked.command, invoked.args, { encoding: "utf8", windowsVerbatimArguments: invoked.windowsVerbatimArguments, env });
  expect(result.stderr).toBe("");
  return JSON.parse(result.stdout) as string[];
}

const ARGS = ["--dir", "C:\\Users\\John Smith\\app", "a&ver"];

describe.runIf(process.platform === "win32")("starting a .cmd tool", () => {
  const file = (): string => shim(path.join(tempDir("ef-shim"), "John & Jane Smith"));

  it.each([
    ["the OpenCode adapter", opencode.commandForBinary],
    ["the build's OpenCode runner", resolveCommandInvocation],
    ["the runtime probes", resolveCliInvocation],
    ["the command-line connections", buildSafeSpawnCommand],
  ])("works for %s", (_name, invocation) => {
    expect(run(invocation(file(), ARGS))).toEqual(ARGS);
  });

  it("starts the tool on the PATH, not one of the same name in the project", async () => {
    const folder = path.dirname(file());
    const project = tempDir("ef-project");
    fs.writeFileSync(path.join(project, "ef-spaced-tool.cmd"), "@echo HIJACKED\r\n");
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !["PATH", "NODEFAULTCURRENTDIRECTORYINEXEPATH"].includes(key.toUpperCase())));
    env.PATH = `${folder};${process.env.PATH ?? ""}`;
    const child = claudeSpawner.spawn("ef-spaced-tool", ["--version"], { cwd: project, env } as never);
    let out = "";
    child.stdout?.on("data", (chunk: Buffer) => (out += String(chunk)));
    await new Promise<void>((resolve) => child.once("exit", () => setTimeout(resolve, 200)));
    expect(JSON.parse(out)).toEqual(["--version"]);
  });

  it("works for a bare name found on the PATH", () => {
    const folder = path.dirname(file());
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== "PATH"));
    env.PATH = `${folder};${process.env.PATH ?? ""}`;
    expect(run(resolveCliInvocation("ef-spaced-tool", ARGS), env)).toEqual(ARGS);
  });
});
