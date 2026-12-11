// covers: AREA-LAUNCHER — the window, its service and the daemon are stopped together; a stale service is replaced
import { describe, expect, it } from "vitest";
import { classifyAppProcesses, newestPluginBuildMs, restartStaleApp, staleServices, stopAppGroup } from "./ef-app-group.mjs";

const FORK = "C:\\Users\\Ayush\\Desktop\\ef harness\\ef-harness-app";
const list = [
  { pid: 1, name: "electron.exe", created: 100, cmd: `"${FORK}\\node_modules\\.bun\\electron\\electron.exe" .` },
  { pid: 2, name: "bun.exe", created: 100, cmd: `bun ${FORK}\\packages\\desktop\\dev.ts` },
  { pid: 3, name: "ef-cli.exe", created: 100, cmd: "C:\\Users\\Ayush\\AppData\\Roaming\\com.efharness.desktop.dev\\cli\\2.0.0\\ef-cli.exe serve" },
  { pid: 4, name: "electron.exe", created: 100, cmd: '"C:\\Program Files\\SomeOtherApp\\electron.exe"' },
  { pid: 5, name: "bun.exe", created: 100, cmd: "bun C:\\other\\project\\server.ts" },
  { pid: 6, name: "ef-cli.exe", created: 100, cmd: "C:\\tools\\ef-cli.exe serve" },
];

describe("classifyAppProcesses", () => {
  it("picks this checkout's window and service by path, and leaves every other process alone", () => {
    const group = classifyAppProcesses(list, { forkDir: FORK });
    expect(group.window.map((p) => p.pid)).toEqual([1, 2]);
    expect(group.service.map((p) => p.pid)).toEqual([3]);
  });

  it("matches the fork folder whatever the slashes and letter case", () => {
    const group = classifyAppProcesses([{ pid: 9, name: "Electron.exe", created: 1, cmd: `${FORK.replace(/\\/g, "/").toUpperCase()}/x` }], { forkDir: FORK });
    expect(group.window.map((p) => p.pid)).toEqual([9]);
  });
});

describe("staleServices", () => {
  it("is a service that started before the newest plugin build", () => {
    expect(staleServices([{ pid: 1, created: 100 }, { pid: 2, created: 300 }], 200).map((p) => p.pid)).toEqual([1]);
    expect(staleServices([{ pid: 1, created: 100 }], 0)).toEqual([]);
  });
});

describe("newestPluginBuildMs", () => {
  it("is the newest of the built plugin files, and 0 when none exist", () => {
    const stat = (file) => {
      if (file.endsWith("gui-experimental.cjs")) return { mtimeMs: 500.4 };
      if (file.endsWith("tui.js")) return { mtimeMs: 300 };
      throw new Error("missing");
    };
    expect(newestPluginBuildMs("R", stat)).toBe(500);
    expect(newestPluginBuildMs("R", () => { throw new Error("none"); })).toBe(0);
  });
});

describe("stopAppGroup and restartStaleApp", () => {
  it("ends the window first, then the service, and nothing else", async () => {
    const killed = [];
    const group = classifyAppProcesses(list, { forkDir: FORK });
    const stopped = await stopAppGroup(group, { kill: (pid) => killed.push(pid), sleep: async () => {} });
    expect(killed).toEqual([1, 2, 3]);
    expect(stopped).toEqual([1, 2, 3]);
  });

  it("closes the app when its service is older than the plugin build, and says so", async () => {
    const killed = [];
    const lines = [];
    const stopped = await restartStaleApp({ repoRoot: "R", forkDir: FORK, kill: (pid) => killed.push(pid), out: (line) => lines.push(line), list: async () => list, newest: () => 200 });
    expect(stopped).toEqual([1, 2, 3]);
    expect(killed).toEqual([1, 2, 3]);
    expect(lines.join("\n")).toMatch(/started before the last plugin build/);
  });

  it("leaves a running app alone when its service is newer than the plugin build", async () => {
    const killed = [];
    const stopped = await restartStaleApp({ repoRoot: "R", forkDir: FORK, kill: (pid) => killed.push(pid), out: () => {}, list: async () => list, newest: () => 50 });
    expect(stopped).toEqual([]);
    expect(killed).toEqual([]);
  });

  it("does nothing when no app is running", async () => {
    const stopped = await restartStaleApp({ repoRoot: "R", forkDir: FORK, kill: () => { throw new Error("must not kill"); }, out: () => {}, list: async () => [], newest: () => 200 });
    expect(stopped).toEqual([]);
  });
});
