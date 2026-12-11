// covers: AREA-IPC — the one rule for the EF Harness pipe name of a profile. scripts/bin/ef.mjs, the daemon and the plugin all import this file,
// so they cannot derive different names for the same profile (plan 24, decision A11.2). Plain ESM with no build step and no dependencies.
import crypto from "node:crypto";
import path from "node:path";

/** The dev profile folder name under %LOCALAPPDATA%. The owner's setup uses it today. */
export const DEV_PROFILE_NAME = "EFHarness-dev";
/** The installed app's profile folder name under %LOCALAPPDATA%. */
export const PROD_PROFILE_NAME = "EFHarness";
/** Pipe names: the dev profile uses `efharness-dev-<user>`; the installed profile uses `efharness-<user>`. */
export const DEV_PIPE_PREFIX = "efharness-dev-";
export const PROD_PIPE_PREFIX = "efharness-";

/** The LOCALAPPDATA folder, with the same fallback everywhere (%USERPROFILE%\AppData\Local). */
export function defaultLocalAppData(env, homedir) {
  const local = typeof env.LOCALAPPDATA === "string" && env.LOCALAPPDATA.length > 0 ? env.LOCALAPPDATA : undefined;
  return local ?? path.join(homedir, "AppData", "Local");
}

/** A user name made safe for a pipe name. */
export function sanitizePipeUser(userName) {
  const cleaned = String(userName ?? "").replace(/[^A-Za-z0-9._-]/g, "_");
  return cleaned.length > 0 ? cleaned : "user";
}

/** The comparison key of a profile folder: resolved and lower-cased, so the same folder always gets the same key. */
export function profileKey(profileDir) {
  return path.resolve(profileDir).toLowerCase();
}

/**
 * The pipe leaf (the name after `\\.\pipe\`) for a profile. Dev profile -> efharness-dev-<user>. Installed profile ->
 * efharness-<user>. Any other profile -> efharness-dev-<user>-<8 hex of sha256 of its folder>, so two profiles never share a pipe.
 */
export function pipeLeafForProfile({ profileDir, userName, localAppData }) {
  const user = sanitizePipeUser(userName);
  const profile = path.resolve(profileDir);
  if (profileKey(profile) === profileKey(path.join(localAppData, DEV_PROFILE_NAME))) return `${DEV_PIPE_PREFIX}${user}`;
  if (profileKey(profile) === profileKey(path.join(localAppData, PROD_PROFILE_NAME))) return `${PROD_PIPE_PREFIX}${user}`;
  const tag = crypto.createHash("sha256").update(profileKey(profile)).digest("hex").slice(0, 8);
  return `${DEV_PIPE_PREFIX}${user}-${tag}`;
}

/**
 * The profile a daemon reports in its session.hello reply (and in harnessd.ready.json), compared with the profile a client
 * expects. Returns the served profile when they differ, or null when they match or the daemon reports none (an older daemon).
 */
export function servedOtherProfile(served, expected) {
  if (typeof served !== "string" || served.length === 0) return null;
  const key = (value) => (process.platform === "win32" ? path.resolve(value).toLowerCase() : path.resolve(value));
  return key(served) === key(expected) ? null : path.resolve(served);
}

/** The one line a user sees when the pipe answers for another profile. */
export function profileMismatchMessage(servedProfile) {
  return `EF backend on this pipe uses another profile (${servedProfile}). Run \`ef stop\`, then \`ef\`.`;
}

/** The full pipe path for a profile: a Windows named pipe, or the profile's socket file elsewhere. */
export function pipePathForProfile({ profileDir, userName, localAppData, platform }) {
  if (platform === "win32") {
    return `\\\\.\\pipe\\${pipeLeafForProfile({ profileDir, userName, localAppData })}`;
  }
  return path.join(path.resolve(profileDir), "harnessd.sock");
}
