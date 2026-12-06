import fs from "node:fs";
import path from "node:path";

export function bundledEfCliPath(options?: {
  readonly resourcesPath?: string;
  readonly platform?: NodeJS.Platform;
}): string | null {
  const resourcesPath =
    options?.resourcesPath ?? (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (!resourcesPath || resourcesPath.trim().length === 0) return null;
  const platform = options?.platform ?? process.platform;
  return path.join(resourcesPath, platform === "win32" ? "ef-cli.exe" : "ef-cli");
}

export function resolveOpenCodeBinaryPath(
  configured?: string,
  options?: {
    readonly resourcesPath?: string;
    readonly platform?: NodeJS.Platform;
    readonly existsSync?: (target: string) => boolean;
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
  const bundled = bundledEfCliPath(options);
  if (bundled && exists(bundled)) {
    return bundled;
  }
  const platform = options?.platform ?? process.platform;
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
): { readonly command: string; readonly args: string[] } {
  const lower = binaryPath.toLowerCase();
  if (lower.endsWith(".mjs") || lower.endsWith(".cjs") || lower.endsWith(".js")) {
    return { command: process.execPath, args: [binaryPath, ...args] };
  }
  if (process.platform === "win32" && (lower.endsWith(".cmd") || lower.endsWith(".bat"))) {
    const comspec = process.env.ComSpec && process.env.ComSpec.trim().length > 0 ? process.env.ComSpec : "cmd.exe";
    return { command: comspec, args: ["/d", "/s", "/c", binaryPath, ...args] };
  }
  return { command: binaryPath, args: [...args] };
}
