// covers: AREA-IPC — the one rule for the EF Harness pipe name of a profile. scripts/bin/ef.mjs, the daemon and the plugin all import this file,
// so they cannot derive different names for the same profile (plan 24, decision A11.2). Plain ESM with no build step and no dependencies.
import crypto from "node:crypto";
import path from "node:path";
import {
  DEV_PIPE_PREFIX,
  DEV_PROFILE_NAME,
  PROD_PIPE_PREFIX,
  PROD_PROFILE_NAME,
  pipeLeafWith,
  sanitizePipeUser,
} from "./pipe-rule.mjs";

export { DEV_PIPE_PREFIX, DEV_PROFILE_NAME, PROD_PIPE_PREFIX, PROD_PROFILE_NAME, sanitizePipeUser };

/** The LOCALAPPDATA folder, with the same fallback everywhere (%USERPROFILE%\AppData\Local). */
export function defaultLocalAppData(env, homedir) {
  const local = typeof env.LOCALAPPDATA === "string" && env.LOCALAPPDATA.length > 0 ? env.LOCALAPPDATA : undefined;
  return local ?? path.join(homedir, "AppData", "Local");
}

/** The comparison key of a profile folder: resolved and lower-cased, so the same folder always gets the same key. */
export function profileKey(profileDir) {
  return path.resolve(profileDir).toLowerCase();
}

/** The pipe leaf for a profile (the rule is in pipe-rule.mjs). */
export function pipeLeafForProfile(input) {
  return pipeLeafWith(input, {
    resolve: path.resolve,
    join: path.join,
    sha256Hex: (text) => crypto.createHash("sha256").update(text).digest("hex"),
  });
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
