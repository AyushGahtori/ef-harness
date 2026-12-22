import { pipeLeafWith } from "../../../../packages/ipc/src/transport/pipe-rule.mjs";

/**
 * Where the main part finds harnessd and the renderer bundle. Same rules as the server part's `resolveConfig`
 * (src/server/config.ts), written over injected Node pieces: the GUI bundle also loads in the window, so it must not
 * require `node:path`, `node:os` or `node:crypto` at the top level. The pipe name comes from the one shared rule
 * (packages/ipc pipe-rule.mjs). `test/gui.system.test.ts` checks both give the same answer.
 */
export interface HostPieces {
  readonly platform: string;
  readonly homedir: string;
  readonly username: string;
  readonly join: (...parts: string[]) => string;
  readonly dirname: (file: string) => string;
  readonly exists: (file: string) => boolean;
  readonly resolve: (dir: string) => string;
  readonly sha256Hex: (text: string) => string;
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
  const windowsPipe = (): string => {
    const localAppData = text(env.LOCALAPPDATA) ?? host.join(host.homedir, "AppData", "Local");
    return `\\\\.\\pipe\\${pipeLeafWith({ profileDir, userName: host.username, localAppData }, host)}`;
  };
  const pipePath =
    text(options.pipePath) ??
    text(env.EF_HARNESS_PIPE) ??
    (host.platform === "win32" ? windowsPipe() : host.join(profileDir, "harnessd.sock"));
  return {
    profileDir,
    pipePath,
    tokenPath: host.join(profileDir, "session.token"),
    rendererIndex: findRendererIndex(options, env, host, startDirs),
  };
}

/**
 * Directories walked to find the renderer. The dev desktop's cwd is the home folder, and the Electron binary
 * sits in the fork's node_modules, so neither walk reaches this repo. The plugin directory does: it is
 * `apps/opencode-plugin`, and the renderer bundle is `apps/renderer/dist/app/index.html` two levels up.
 */
export function rendererSearchDirs(input: {
  readonly pluginDir: string | undefined;
  readonly here: string;
  readonly execDir: string;
  readonly resourcesDir: string | undefined;
  readonly cwd: string;
}): string[] {
  const dirs = [input.pluginDir, input.here, input.execDir, input.resourcesDir, input.cwd];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const dir of dirs) {
    const value = text(dir);
    if (!value || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

/** `rendererDir` option, then `EF_HARNESS_RENDERER_DIR` when that folder has a build, then a packaged `resources/ef-renderer` or a source checkout. */
export function findRendererIndex(options: Readonly<Record<string, unknown>>, env: Env, host: HostPieces, startDirs: readonly string[]): string | undefined {
  const explicit = text(options.rendererDir) ?? text(env.EF_HARNESS_RENDERER_DIR);
  if (explicit) {
    const file = host.join(explicit, "index.html");
    if (host.exists(file)) return file;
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
