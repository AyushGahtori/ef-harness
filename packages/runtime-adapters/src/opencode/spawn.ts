import fs from "node:fs";
import path from "node:path";
import { batchCommandArgs } from "@ef-harness/governor";

/**
 * Where the installer puts the bundled ef-cli, in the order the resolver checks it: the resources root first (the NSIS
 * install ships resources/ef-cli.exe), then resources/bin (the launcher folder). Empty when no resources path is known.
 */
export function bundledEfCliCandidates(options?: {
  readonly resourcesPath?: string;
  readonly platform?: NodeJS.Platform;
}): string[] {
  const resourcesPath =
    options?.resourcesPath ?? (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (!resourcesPath || resourcesPath.trim().length === 0) return [];
  const platform = options?.platform ?? process.platform;
  const name = platform === "win32" ? "ef-cli.exe" : "ef-cli";
  return [path.join(resourcesPath, name), path.join(resourcesPath, "bin", name)];
}

/** The first bundled ef-cli candidate (the resources root), or null when no resources path is known. */
export function bundledEfCliPath(options?: {
  readonly resourcesPath?: string;
  readonly platform?: NodeJS.Platform;
}): string | null {
  return bundledEfCliCandidates(options)[0] ?? null;
}

/**
 * True when `target` can be launched: a regular, non-empty file that is executable. On Windows the launchable
 * extensions are .exe, .cmd and .bat (a file with no executable extension is not a runnable binary there). On POSIX
 * the X_OK access bit is required. A zero-byte stub is never usable.
 */
export function isUsableBinary(target: string, platform: NodeJS.Platform = process.platform): boolean {
  try {
    const stat = fs.statSync(target);
    if (!stat.isFile() || stat.size === 0) return false;
    if (platform === "win32") return /\.(exe|cmd|bat)$/i.test(target);
    fs.accessSync(target, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Picks the binary the OpenCode adapter runs, in this order: an explicit configured path (anything but "opencode"),
 * OPENCODE_BINARY, the bundled ef-cli(.exe) under process.resourcesPath, a global npm opencode.cmd on Windows, and
 * finally "opencode" on PATH. A bundled candidate that is missing, not a regular file, empty or not executable is
 * skipped, so an install without the bundle still resolves to a separate OpenCode.
 */
export function resolveOpenCodeBinaryPath(
  configured?: string,
  options?: {
    readonly resourcesPath?: string;
    readonly platform?: NodeJS.Platform;
    readonly existsSync?: (target: string) => boolean;
    readonly isUsable?: (target: string) => boolean;
    readonly env?: Readonly<Record<string, string | undefined>>;
  },
): string {
  const trimmed = configured?.trim();
  if (trimmed && trimmed.length > 0 && trimmed !== "opencode") {
    return trimmed;
  }
  const env = options?.env ?? process.env;
  const fromEnv = env.OPENCODE_BINARY?.trim();
  if (fromEnv && fromEnv.length > 0) {
    return fromEnv;
  }
  const exists = options?.existsSync ?? fs.existsSync;
  const platform = options?.platform ?? process.platform;
  const usable = options?.isUsable ?? ((target: string) => isUsableBinary(target, platform));
  for (const bundled of bundledEfCliCandidates(options)) {
    if (exists(bundled) && usable(bundled)) return bundled;
  }
  if (platform === "win32") {
    const npmGlobal = env.APPDATA?.trim();
    if (npmGlobal && npmGlobal.length > 0) {
      const cmd = path.join(npmGlobal, "npm", "opencode.cmd");
      if (exists(cmd)) return cmd;
    }
  }
  return "opencode";
}

export function commandForBinary(
  binaryPath: string,
  args: readonly string[],
): { readonly command: string; readonly args: string[]; readonly windowsVerbatimArguments: boolean } {
  const lower = binaryPath.toLowerCase();
  if (lower.endsWith(".mjs") || lower.endsWith(".cjs") || lower.endsWith(".js")) {
    return { command: process.execPath, args: [binaryPath, ...args], windowsVerbatimArguments: false };
  }
  if (process.platform === "win32" && (lower.endsWith(".cmd") || lower.endsWith(".bat"))) {
    const comspec = process.env.ComSpec && process.env.ComSpec.trim().length > 0 ? process.env.ComSpec : "cmd.exe";
    // The line is quoted here, so it must be spawned as it is: a folder with spaces stays one path.
    return { command: comspec, args: batchCommandArgs(binaryPath, args), windowsVerbatimArguments: true };
  }
  return { command: binaryPath, args: [...args], windowsVerbatimArguments: false };
}
