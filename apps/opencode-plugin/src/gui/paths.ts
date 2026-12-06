/**
 * Where the main part finds harnessd and the renderer bundle. Same rules as the server part's `resolveConfig`
 * (src/server/config.ts), written over injected Node pieces: the GUI bundle also loads in the window, so it must not
 * require `node:path` or `node:os` at the top level. `test/gui.test.ts` checks both give the same answer.
 */
export interface HostPieces {
  readonly platform: string;
  readonly homedir: string;
  readonly username: string;
  readonly join: (...parts: string[]) => string;
  readonly dirname: (file: string) => string;
  readonly exists: (file: string) => boolean;
}

type Env = Readonly<Record<string, string | undefined>>;

export interface EmbedPaths {
  readonly profileDir: string;
  readonly pipePath: string;
  readonly tokenPath: string;
  /** The renderer's `index.html`, or undefined when no build is found (the panel then says so). */
  readonly rendererIndex: string | undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

export function resolveEmbedPaths(options: Readonly<Record<string, unknown>>, env: Env, host: HostPieces, startDirs: readonly string[]): EmbedPaths {
  const profileDir =
    text(options.profileDir) ??
    text(env.EF_HARNESS_PROFILE) ??
    (host.platform === "win32"
      ? host.join(text(env.LOCALAPPDATA) ?? host.join(host.homedir, "AppData", "Local"), "EFHarness")
      : host.join(text(env.XDG_DATA_HOME) ?? host.join(host.homedir, ".local", "share"), "EFHarness"));
  const sanitized = host.username.replace(/[^A-Za-z0-9._-]/g, "_") || "user";
  const pipePath =
    text(options.pipePath) ??
    text(env.EF_HARNESS_PIPE) ??
    (host.platform === "win32" ? `\\\\.\\pipe\\efharness-${sanitized}` : host.join(profileDir, "harnessd.sock"));
  return {
    profileDir,
    pipePath,
    tokenPath: host.join(profileDir, "session.token"),
    rendererIndex: findRendererIndex(options, env, host, startDirs),
  };
}

/** `rendererDir` option, then `EF_HARNESS_RENDERER_DIR`, then a packaged `resources/ef-renderer` or a source checkout. */
export function findRendererIndex(options: Readonly<Record<string, unknown>>, env: Env, host: HostPieces, startDirs: readonly string[]): string | undefined {
  const explicit = text(options.rendererDir) ?? text(env.EF_HARNESS_RENDERER_DIR);
  if (explicit) {
    const file = host.join(explicit, "index.html");
    return host.exists(file) ? file : undefined;
  }
  const relatives = [
    host.join("resources", "ef-renderer", "index.html"),
    host.join("ef-renderer", "index.html"),
    host.join("apps", "renderer", "dist", "app", "index.html"),
  ];
  for (const start of startDirs) {
    let dir = start;
    for (let depth = 0; depth < 10; depth += 1) {
      for (const relative of relatives) {
        const candidate = host.join(dir, relative);
        if (host.exists(candidate)) return candidate;
      }
      const parent = host.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  return undefined;
}
