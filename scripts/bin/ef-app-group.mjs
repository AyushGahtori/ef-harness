// The desktop app is three processes: the Electron window (and its dev tooling), the background service that loads the EF
// plugin (ef-cli), and harnessd. They have to come and go together. This module finds the first two, so `ef stop` can end
// them with the daemon and `ef` can replace a service that still runs an older plugin build.
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const norm = (value) => String(value ?? "").replace(/\//g, "\\").toLowerCase();

/** The window and service processes of this checkout's app, from a process list. Matching is by path, never by name alone. */
export function classifyAppProcesses(list, { forkDir }) {
  const fork = norm(forkDir);
  const window = [];
  const service = [];
  for (const proc of list) {
    const name = String(proc.name ?? "").toLowerCase();
    const command = norm(proc.cmd);
    if ((name === "electron.exe" || name === "bun.exe") && fork !== "" && command.includes(fork)) window.push(proc);
    // The service is the CLI the desktop installs under its own data folder (com.efharness.desktop[.dev]\cli\...).
    else if ((name === "ef-cli.exe" || name === "ef-cli-dev.exe") && command.includes("com.efharness.desktop")) service.push(proc);
  }
  return { window, service };
}

/** Service processes that started before the newest plugin build: they still run the old plugin. */
export function staleServices(service, newestPluginBuildMs) {
  return service.filter((proc) => typeof proc.created === "number" && proc.created < newestPluginBuildMs);
}

/** The newest modification time among the built plugin files the service loads (0 when none can be read). */
export function newestPluginBuildMs(repoRoot, stat = (file) => fs.statSync(file)) {
  let newest = 0;
  for (const name of ["ef-harness.plugin.js", "gui-experimental.cjs", "tui.js"]) {
    try {
      newest = Math.max(newest, Math.round(stat(path.join(repoRoot, "apps", "opencode-plugin", "dist", name)).mtimeMs));
    } catch {
      // A missing file is not newer than anything.
    }
  }
  return newest;
}

/** Windows process list: [{ pid, name, created (ms), cmd }] for the process names this module cares about. */
export function listAppProcesses({ run = execFile } = {}) {
  const script =
    "Get-CimInstance Win32_Process | Where-Object { $_.Name -match '^(ef-cli|ef-cli-dev|electron|bun)\\.exe$' } | " +
    "ForEach-Object { [pscustomobject]@{ pid = $_.ProcessId; name = $_.Name; cmd = $_.CommandLine; created = [DateTimeOffset]::new($_.CreationDate).ToUnixTimeMilliseconds() } } | ConvertTo-Json -Compress";
  return new Promise((resolve) => {
    run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { windowsHide: true, timeout: 15_000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
      if (error || !stdout) return resolve([]);
      try {
        const parsed = JSON.parse(stdout);
        resolve(Array.isArray(parsed) ? parsed : [parsed]);
      } catch {
        resolve([]);
      }
    });
  });
}

/**
 * Ends the window (with its dev tooling) and then the service, each by verified pid and with its children.
 * Returns the pids stopped. `kill` is the launcher's killProcessTree.
 */
export async function stopAppGroup(group, { kill, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }) {
  const stopped = [];
  for (const proc of [...group.window, ...group.service]) {
    kill(proc.pid);
    stopped.push(proc.pid);
  }
  if (stopped.length > 0) await sleep(1_000);
  return stopped;
}

/**
 * Before a launch: when a service still runs an older plugin build than the one on disk, end the whole app group, so the
 * new window starts a service that loads the new plugin. Returns the pids stopped (empty when nothing was stale).
 */
export async function restartStaleApp({ repoRoot, forkDir, kill, out, list = listAppProcesses, newest = newestPluginBuildMs }) {
  const group = classifyAppProcesses(await list(), { forkDir });
  if (staleServices(group.service, newest(repoRoot)).length === 0) return [];
  const stopped = await stopAppGroup(group, { kill });
  out(`ef: the running app was started before the last plugin build, so it was closed (${stopped.length} process${stopped.length === 1 ? "" : "es"}) and starts again with the new build.`);
  return stopped;
}
