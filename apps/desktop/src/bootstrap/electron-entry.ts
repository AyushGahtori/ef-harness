
import { sanitizePipeUser } from "../../../../packages/ipc/src/transport/pipe-name.mjs";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startDesktopMain, type ElectronHost } from "./main.js";

function repositoryRoot(startDir: string): string {
  let dir = startDir;
  for (let i = 0; i < 8; i += 1) {
    if (fs.existsSync(path.join(dir, "pnpm-workspace.yaml"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error("EF Harness repository root was not found");
}

function loadHost(): ElectronHost {
  const require = createRequire(import.meta.url);
  const loaded: unknown = require("electron");
  if (typeof loaded !== "object" || loaded === null) {
    throw new Error("Launch the M1 viewer with Electron. Plain Node only returns the executable path.");
  }
  return loaded as ElectronHost;
}

function text(value: string | undefined, fallback: string): string {
  return value && value.length > 0 ? value : fallback;
}

function numberEnv(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

const root = repositoryRoot(path.dirname(fileURLToPath(import.meta.url)));
const local = process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local");
const user = sanitizePipeUser(os.userInfo().username);
const surface = process.env.EF_HARNESS_SURFACE === "m1" ? "m1" : "shell";
const profileDir = text(process.env.EF_HARNESS_PROFILE, path.join(local, "EFHarness"));
const viewerRoot =
  surface === "m1"
    ? path.join(root, "apps", "renderer", "src", "m1-viewer")
    : path.join(root, "apps", "renderer", "dist", "app");

const host = loadHost();
void startDesktopMain(host, {
  appVersion: text(process.env.EF_HARNESS_APP_VERSION, localBuildStamp(root)),
  appName: text(process.env.EF_HARNESS_APP_NAME, "EF Harness"),
  profileDir,
  pipePath: text(process.env.EF_HARNESS_PIPE, `\\\\.\\pipe\\efharness-${user}`),
  viewerRoot,
  surface,
  daemonScript: path.join(root, "apps", "daemon", "dist", "bootstrap", "harnessd-main.js"),
  execPath: process.execPath,
  idleMs: numberEnv(process.env.EF_HARNESS_IDLE_MS, 60_000),
  simStepMs: numberEnv(process.env.EF_HARNESS_SIM_STEP_MS, 80),
  sandboxTier: text(process.env.EF_HARNESS_SANDBOX_TIER, "C"),
  diffNote: text(process.env.EF_HARNESS_DIFF_NOTE, "worker note: grouped print rows"),
  // Real builds are the default: the simulated task only runs when a developer asks for it.
  simTask: process.env.EF_HARNESS_SIM_TASK === "1",
  repoRoot: root,
}).catch((error: unknown) => {
  const message = error instanceof Error ? error.stack ?? error.message : "M1 viewer failed";
  const target = path.join(profileDir, "logs", "viewer-fatal.log");
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, `${new Date().toISOString()}\n${message}\n`);
  } catch {
    // Best-effort fatal log write before forced exit.
  }
  console.error(message);
  process.exitCode = 1;
  // Electron's main loop stays alive forever on unhandled rejection unless we explicitly exit,
  // which would leave a headless process holding the single-instance lock.
  host.app.exit(1);
});

/** Local build stamp: hashes desktop, daemon, and renderer build outputs so any rebuild invalidates a stale daemon. */
function localBuildStamp(repoRoot: string): string {
  const override = process.env.EF_HARNESS_BUILD_STAMP;
  if (override && override.length > 0) return override;
  const targets = [
    fileURLToPath(import.meta.url),
    path.join(path.dirname(fileURLToPath(import.meta.url)), "main.js"),
    path.join(repoRoot, "apps", "daemon", "dist", "bootstrap", "harnessd-main.js"),
    path.join(repoRoot, "apps", "daemon", "dist", "bootstrap", "daemon-server.js"),
    path.join(repoRoot, "apps", "renderer", "dist", "app", "app.js"),
  ];
  let maxMtime = 0;
  let totalSize = 0;
  for (const target of targets) {
    try {
      const stat = fs.statSync(target);
      maxMtime = Math.max(maxMtime, Math.round(stat.mtimeMs));
      totalSize += stat.size;
    } catch {
      // Optional artifact may not exist in alternate modes (e.g. m1 surface).
    }
  }
  return maxMtime > 0 ? `0.0.0+${maxMtime.toString(36)}.${totalSize.toString(36)}` : "0.0.0";
}
