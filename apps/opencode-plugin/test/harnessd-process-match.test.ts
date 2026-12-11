// covers: AREA-PLUGIN — a process is treated as harnessd only when node runs harnessd-main.js; a shell that merely mentions it, and this process, are never killed
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { isHarnessdCommandLine, terminateHungDaemon } from "../src/server/harnessd/spawn-guard.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("isHarnessdCommandLine", () => {
  it("matches node running the harnessd-main.js script, quoted or not, with Windows or POSIX paths", () => {
    expect(isHarnessdCommandLine('"C:\\Program Files\\nodejs\\node.exe" "C:\\app\\dist\\bootstrap\\harnessd-main.js" --flag')).toBe(true);
    expect(isHarnessdCommandLine("/usr/bin/node /opt/ef/harnessd-main.js")).toBe(true);
    expect(isHarnessdCommandLine("node.exe C:\\app\\harnessd-main.js")).toBe(true);
  });

  it("does not match a shell whose command text only mentions the script, or another program", () => {
    expect(isHarnessdCommandLine('powershell.exe -NoProfile -Command "Get-Process node | Where-Object { $_ -match harnessd-main.js }"')).toBe(false);
    expect(isHarnessdCommandLine("C:\\Windows\\System32\\cmd.exe /c echo harnessd-main.js")).toBe(false);
    expect(isHarnessdCommandLine("notepad.exe harnessd-main.js")).toBe(false);
    expect(isHarnessdCommandLine("node other-script.js --note harnessd-main.js.bak")).toBe(false);
    expect(isHarnessdCommandLine("")).toBe(false);
  });
});

describe("terminateHungDaemon", () => {
  function profileNaming(pids: { lock: number; ready: number }): string {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), "ef-hung-match-"));
    dirs.push(profile);
    fs.writeFileSync(path.join(profile, "daemon.lock"), JSON.stringify({ pid: pids.lock }));
    fs.writeFileSync(path.join(profile, "harnessd.ready.json"), JSON.stringify({ pid: pids.ready }));
    return profile;
  }

  it("kills only the node harnessd, not the shell that mentions it, and never this process", async () => {
    const profile = profileNaming({ lock: 4242, ready: 4243 });
    const killed: number[] = [];
    const lines: Record<number, string> = {
      4242: 'powershell.exe -Command "harnessd-main.js"',
      4243: '"C:\\Program Files\\nodejs\\node.exe" "C:\\ef\\harnessd-main.js"',
    };
    const result = await terminateHungDaemon(profile, {
      alive: () => true,
      commandLine: async (pid) => lines[pid] ?? null,
      kill: (pid) => killed.push(pid),
    });
    expect(result).toEqual([4243]);
    expect(killed).toEqual([4243]);
  });

  it("skips this process even when its own command line matches", async () => {
    const profile = profileNaming({ lock: process.pid, ready: 5151 });
    const killed: number[] = [];
    await terminateHungDaemon(profile, {
      alive: () => true,
      commandLine: async () => "node harnessd-main.js",
      kill: (pid) => killed.push(pid),
    });
    expect(killed).toEqual([5151]);
  });
});
