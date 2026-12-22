// covers: AREA-IPC — the pipe-name rule itself, with no imports. pipe-name.mjs runs it with Node's own pieces; the
// plugin's window bundle, which must not require Node modules at load time, passes them in.

/** The dev profile folder name under %LOCALAPPDATA%. The owner's setup uses it today. */
export const DEV_PROFILE_NAME = "EFHarness-dev";
/** The installed app's profile folder name under %LOCALAPPDATA%. */
export const PROD_PROFILE_NAME = "EFHarness";
/** Pipe names: the dev profile uses `efharness-dev-<user>`; the installed profile uses `efharness-<user>`. */
export const DEV_PIPE_PREFIX = "efharness-dev-";
export const PROD_PIPE_PREFIX = "efharness-";

/** A user name made safe for a pipe name. */
export function sanitizePipeUser(userName) {
  const cleaned = String(userName ?? "").replace(/[^A-Za-z0-9._-]/g, "_");
  return cleaned.length > 0 ? cleaned : "user";
}

/**
 * The pipe leaf (the name after `\\.\pipe\`) for a profile. Dev profile -> efharness-dev-<user>. Installed profile ->
 * efharness-<user>. Any other profile -> efharness-dev-<user>-<8 hex of sha256 of its folder>, so two profiles never share a pipe.
 * Folders are compared resolved and lower-cased.
 */
export function pipeLeafWith({ profileDir, userName, localAppData }, { resolve, join, sha256Hex }) {
  const key = (dir) => resolve(dir).toLowerCase();
  const user = sanitizePipeUser(userName);
  const profile = key(profileDir);
  if (profile === key(join(localAppData, DEV_PROFILE_NAME))) return `${DEV_PIPE_PREFIX}${user}`;
  if (profile === key(join(localAppData, PROD_PROFILE_NAME))) return `${PROD_PIPE_PREFIX}${user}`;
  return `${DEV_PIPE_PREFIX}${user}-${sha256Hex(profile).slice(0, 8)}`;
}
