/**
 * What a package manager gets from EF's own environment. An install can run code from the project or from a package
 * (install scripts, `.pnpmfile.cjs`), so it is given a list, never the whole environment with the person's keys.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** What any program needs to start, on Windows and elsewhere. No proxy, no folder of the person. */
export const ENV_PASSTHROUGH = [
  "PATH",
  "Path",
  "PATHEXT",
  "SystemRoot",
  "SYSTEMROOT",
  "WINDIR",
  "COMSPEC",
  "TEMP",
  "TMP",
  "NUMBER_OF_PROCESSORS",
  "OS",
  "PROCESSOR_ARCHITECTURE",
] as const;

/** What an install outside the sandbox also needs: the person's folders, the way to the internet and its certificates. */
const PACKAGE_MANAGER_PASSTHROUGH = new Set(
  [
    ...ENV_PASSTHROUGH,
    "HOME", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "USERNAME", "USER", "LOGNAME", "SHELL",
    "APPDATA", "LOCALAPPDATA", "PROGRAMDATA", "ALLUSERSPROFILE", "PUBLIC", "SYSTEMDRIVE", "COMPUTERNAME",
    "PROGRAMFILES", "PROGRAMFILES(X86)", "PROGRAMW6432", "COMMONPROGRAMFILES", "COMMONPROGRAMFILES(X86)", "COMMONPROGRAMW6432",
    "TMPDIR", "LANG", "LC_ALL", "LC_CTYPE", "XDG_CACHE_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME",
    "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "ALL_PROXY",
    "NODE_EXTRA_CA_CERTS", "NODE_USE_SYSTEM_CA", "NODE_USE_ENV_PROXY", "SSL_CERT_FILE", "SSL_CERT_DIR",
    "PNPM_HOME", "COREPACK_HOME", "COREPACK_ENABLE_DOWNLOAD_PROMPT", "COREPACK_NPM_REGISTRY", "VOLTA_HOME",
  ].map((name) => name.toUpperCase()),
);

/** npm's and pnpm's own settings: the registry, a private registry's sign-in, certificates. */
const MANAGER_SETTING = /^(?:p?npm)_config_/i;

/** The names the person's own `.npmrc` takes a value from, such as ${"`${NPM_TOKEN}`"}. A project's file is not asked. */
function namedByOwnNpmrc(source: NodeJS.ProcessEnv): Set<string> {
  const home = source.HOME ?? source.USERPROFILE ?? os.homedir();
  try {
    const text = fs.readFileSync(source.npm_config_userconfig ?? path.join(home, ".npmrc"), "utf8");
    return new Set([...text.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)\??\}/g)].map((found) => found[1]!.toUpperCase()));
  } catch {
    return new Set();
  }
}

/** The environment for a package manager run, from `source` plus `extra`. */
export function packageManagerEnv(extra: Readonly<Record<string, string>> = {}, source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const named = namedByOwnNpmrc(source);
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(source)) {
    const upper = name.toUpperCase();
    if (value !== undefined && (PACKAGE_MANAGER_PASSTHROUGH.has(upper) || MANAGER_SETTING.test(name) || named.has(upper))) env[name] = value;
  }
  return { ...env, ...extra };
}

/** What a registry or the manager prints when the sign-in it needs was not there. */
const REFUSED_SIGN_IN = /\bE40[13]\b|ERR_PNPM_FETCH_40[13]|\b40[13] (?:Unauthorized|Forbidden)\b|Failed to replace env in config/i;

/**
 * One plain sentence for an install that failed because the project's own `.npmrc` takes a token from a name EF keeps
 * out of installs; null for any other failure. The token's value is never read.
 */
export function keptOutTokenNotice(projectDir: string, output: string, source: NodeJS.ProcessEnv = process.env): string | null {
  if (!REFUSED_SIGN_IN.test(output)) return null;
  let text: string;
  try {
    text = fs.readFileSync(path.join(projectDir, ".npmrc"), "utf8");
  } catch {
    return null;
  }
  const passed = new Set([...namedByOwnNpmrc(source), ...Object.keys(packageManagerEnv({}, source)).map((name) => name.toUpperCase())]);
  const lines = text.split("\n").filter((line) => !/^\s*[#;]/.test(line));
  const name = lines.flatMap((line) => [...line.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)\??\}/g)].map((found) => found[1]!)).find((one) => !passed.has(one.toUpperCase()));
  return name === undefined
    ? null
    : `The packages could not be installed: this project needs the private token ${name}, which EF does not pass on to installs. Copy the line with ${name} from the project's .npmrc into the .npmrc file in your home folder, then try again.`;
}
