import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pipePathForProfile } from "../../../../packages/ipc/src/transport/pipe-name.mjs";

export function sanitizeUser(name: string): string {
  const cleaned = name.replace(/[^A-Za-z0-9._-]/g, "_");
  return cleaned.length > 0 ? cleaned : "user";
}

/** `\\.\pipe\efharness-<user>` — one pipe per Windows user. */
export function userPipePath(user: string): string {
  return `\\\\.\\pipe\\efharness-${sanitizeUser(user)}`;
}

export function profileFromLocalAppData(localAppData: string): string {
  return path.join(localAppData, "EFHarness");
}

export function defaultProfileDir(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.EF_HARNESS_PROFILE;
  if (override && override.length > 0) return override;
  const local = env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local");
  return profileFromLocalAppData(local);
}

/**
 * The path harnessd listens on. On Windows it must be a named pipe (`\\.\pipe\<name>`). A file path such as
 * `C:\...\x.sock` is handed to the pipe API as a pipe name, and the OS refuses it with EACCES, so it is rejected here
 * with a message that names the expected form.
 */
export function defaultPipePath(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  warn: (message: string) => void = () => undefined,
): string {
  const override = env.EF_HARNESS_PIPE;
  // Unset: the pipe of the profile this daemon serves, from the one shared rule (packages/ipc pipe-name.mjs).
  let pipePath =
    override && override.length > 0
      ? override
      : pipePathForProfile({
          profileDir: defaultProfileDir(env),
          userName: os.userInfo().username,
          localAppData: env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local"),
          platform,
        });
  // A caller whose shell collapsed `\\` to `\` sends `\.\pipe\<name>`: that one leading backslash is restored, with a warning.
  if (platform === "win32" && pipePath.toLowerCase().startsWith("\\.\\pipe\\")) {
    const restored = `\\${pipePath}`;
    warn(`EF_HARNESS_PIPE had one leading backslash; using ${restored}`);
    pipePath = restored;
  }
  if (platform === "win32" && !pipePath.toLowerCase().startsWith("\\\\.\\pipe\\")) {
    throw new Error(`EF_HARNESS_PIPE must be a Windows named pipe (\\\\.\\pipe\\<name>), not a file path: ${pipePath}`);
  }
  return pipePath;
}

export function sessionTokenPath(profileDir: string): string {
  return path.join(profileDir, "session.token");
}

export function readyFilePath(profileDir: string): string {
  return path.join(profileDir, "harnessd.ready.json");
}

export function shutdownReceiptPath(profileDir: string): string {
  return path.join(profileDir, "harnessd.shutdown.json");
}

export function lockFilePath(profileDir: string): string {
  return path.join(profileDir, "daemon.lock");
}

export function logFilePath(profileDir: string): string {
  return path.join(profileDir, "logs", "harnessd.jsonl");
}

export function globalDatabasePath(profileDir: string): string {
  return path.join(profileDir, "global.db");
}

export function stateDatabasePath(profileDir: string): string {
  return path.join(profileDir, "projects", "m1", "state.db");
}

export function repositoryRoot(startDir: string): string {
  let dir = startDir;
  for (let i = 0; i < 8; i += 1) {
    if (fs.existsSync(path.join(dir, "pnpm-workspace.yaml"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error("EF Harness repository root was not found");
}

/**
 * Build stamp used for stale-daemon detection. Both the desktop launcher and the daemon read the
 * same built module, so its mtime+size changes on every rebuild and `ensureHarnessd` can park an
 * old daemon instead of silently reusing it (both sides used to hardcode "0.0.0").
 */
export function buildStamp(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.EF_HARNESS_BUILD_STAMP;
  if (override && override.length > 0) return override;
  try {
    const stat = fs.statSync(fileURLToPath(import.meta.url));
    return `0.0.0+${Math.round(stat.mtimeMs).toString(36)}.${stat.size.toString(36)}`;
  } catch {
    return "0.0.0";
  }
}
