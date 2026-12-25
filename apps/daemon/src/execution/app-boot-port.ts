/**
 * Boots the built project for the final audit's browser pass: `build` then `start` when the project has both (that is
 * what catches bundling and server-rendering errors), else `dev`. A project of plain files (an index.html, no scripts)
 * is served from this process. `stop()` kills the whole process tree, so no server is left holding a port or the audit
 * checkout.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import type { AppBootPort, BootedApp } from "@ef-harness/integrator";
import { DEV_JOB_LIMITS, leaseLoopbackPort, lineForPort, outputTail, serverEnv, shellLine, wait, waitForServer } from "../preview/dev-process.js";
import { PreviewJobSupervisor } from "../preview/preview-job-supervisor.js";
import { readProjectConfig } from "./project-setup.js";

const BUILD_TIMEOUT_MS = 5 * 60_000;
const DEFAULT_STABILITY_MS = 600;

export interface ProjectRunScripts {
  readonly build: string | null;
  readonly start: string | null;
  readonly dev: string | null;
  readonly port: number;
  /** package.json scripts, to start the server on the port EF picks. */
  readonly scripts: Readonly<Record<string, string>>;
}

/** How the project says it runs: `.ef/project.yaml` first, else its package.json scripts. */
export function runScriptsOf(worktreePath: string): ProjectRunScripts {
  const config = readProjectConfig(worktreePath);
  let scripts: Record<string, string> = {};
  try {
    scripts = (JSON.parse(fs.readFileSync(path.join(worktreePath, "package.json"), "utf8")) as { scripts?: Record<string, string> }).scripts ?? {};
  } catch {
    scripts = {};
  }
  const manager = config?.packageManager ?? "pnpm";
  const script = (name: string): string | null => (scripts[name] ? `${manager} run ${name}` : null);
  const dev = config?.dev ?? script("dev");
  // The starter's `start` is for the person who uses the app; EF's own checks stay on the dev server, on this computer.
  let start = dev !== null && /\bvite preview\b/.test(scripts.start ?? "") ? null : (config?.start ?? script("start"));
  if (start === null && dev === null) {
    for (const rel of ["src/server.ts", "src/server.js", "src/server.mjs"]) {
      const full = path.join(worktreePath, rel);
      if (!fs.existsSync(full)) continue;
      try {
        const src = fs.readFileSync(full, "utf8");
        if (/\b(?:listen|createServer|start\w*Server)\s*\(/.test(src)) {
          start = `node ${rel}`;
          break;
        }
      } catch {
        // ignore unreadable server file
      }
    }
  }
  return {
    build: config?.build ?? script("build"),
    start,
    dev,
    port: config?.port ?? 3000,
    scripts,
  };
}

/** The folder of a project made of plain files, or null when it has no index.html to open. */
export function staticRootOf(worktreePath: string): string | null {
  return [worktreePath, path.join(worktreePath, "public")].find((dir) => fs.existsSync(path.join(dir, "index.html"))) ?? null;
}

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
};

/** The file a request names under `root`, or null when it is not there or would leave the folder. */
function fileFor(root: string, url: string): string | null {
  let asked: string;
  try {
    asked = decodeURIComponent(new URL(url, "http://127.0.0.1").pathname);
  } catch {
    return null;
  }
  let file = path.join(root, asked);
  if (file !== root && !file.startsWith(root + path.sep)) return null;
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, "index.html");
  else if (!fs.existsSync(file)) file = `${file}.html`;
  return fs.existsSync(file) ? file : null;
}

async function serveFiles(folder: string): ReturnType<AppBootPort["boot"]> {
  const root = path.resolve(folder);
  const server = http.createServer((request, response) => {
    const file = fileFor(root, request.url ?? "/");
    if (file === null) {
      response.writeHead(404, { "content-type": "text/plain" }).end("Not found");
      return;
    }
    response.writeHead(200, { "content-type": CONTENT_TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream" });
    fs.createReadStream(file).pipe(response);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    baseUrl: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
    pid: process.pid,
    alive: () => server.listening,
    stop: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

export function createProjectAppBootPort(input: {
  readonly worktreePath: string;
  /** Where the job registry is kept. */
  readonly stateDir: string;
  readonly timeoutMs?: number;
  /** How long the server must stay alive and keep answering after first response (catches crash-on-boot timers). */
  readonly stabilityMs?: number;
  /** Called after the app was built, before it is started. */
  readonly onBuilt?: () => void;
}): AppBootPort {
  // Started again for the same files, the app is not built again.
  let built = false;
  const start = async (wantedPort?: number): Promise<BootedApp> => {
    const scripts = runScriptsOf(input.worktreePath);
    const production = scripts.build !== null && scripts.start !== null;
    const command = production ? scripts.start! : scripts.dev ?? scripts.start;
    if (command === null) {
      const files = staticRootOf(input.worktreePath);
      if (files !== null) return serveFiles(files);
      throw new Error("no dev/start script in .ef/project.yaml or package.json");
    }
    fs.mkdirSync(input.stateDir, { recursive: true });
    const jobs = new PreviewJobSupervisor(path.join(input.stateDir, "audit-jobs.sqlite"), DEV_JOB_LIMITS);
    let spawnedJob: Awaited<ReturnType<PreviewJobSupervisor["spawn"]>> | null = null;
    let releasePort = (): void => undefined;
    try {
      if (production && !built) {
        const build = await jobs.spawn({ ...shellLine(scripts.build!), cwd: input.worktreePath, env: serverEnv(scripts.port) });
        const done = await Promise.race([build.exited, wait(BUILD_TIMEOUT_MS).then(() => null)]);
        const output = outputTail(build);
        await jobs.terminate(build.jobId);
        if (done === null) throw new Error(`\`${scripts.build!}\` took more than 5 minutes`);
        if (done.code !== 0) throw new Error(`\`${scripts.build!}\` failed:\n${output}`);
        built = true;
        input.onBuilt?.();
      }
      // The project's own port when it is free: many apps listen there whatever PORT says.
      const { port, release } = await leaseLoopbackPort(wantedPort ?? scripts.port);
      releasePort = release;
      const job = await jobs.spawn({ ...shellLine(lineForPort(command, scripts.scripts, port)), cwd: input.worktreePath, env: serverEnv(port) });
      spawnedJob = job;
      const baseUrl = await waitForServer(job, port, command, input.timeoutMs ?? 60_000);
      // Verify the server stays alive briefly after its first answer (catches servers that start then die).
      const stabilityMs = Math.max(0, input.stabilityMs ?? DEFAULT_STABILITY_MS);
      const stableUntil = Date.now() + stabilityMs;
      while (Date.now() < stableUntil) {
        const exited = job.poll();
        if (exited !== null) {
          throw new Error(`\`${command}\` exited shortly after starting (code ${String(exited.code ?? "unknown")}):\n${outputTail(job)}`);
        }
        await wait(Math.min(100, Math.max(1, stableUntil - Date.now())));
      }
      const exitedAfterWait = job.poll();
      if (exitedAfterWait !== null) {
        throw new Error(`\`${command}\` exited shortly after starting (code ${String(exitedAfterWait.code ?? "unknown")}):\n${outputTail(job)}`);
      }
      // Any answer will do: a page that says 500 is read by the browser check, not taken for a dead server.
      const stillUp = await fetch(`${baseUrl}/`, { signal: AbortSignal.timeout(10_000), redirect: "manual" }).then(
        () => true,
        () => false,
      );
      if (!stillUp || job.poll() !== null) {
        throw new Error(`\`${command}\` stopped answering right after boot:\n${outputTail(job)}`);
      }
      return {
        baseUrl,
        pid: job.pid,
        output: () => outputTail(job),
        alive: () => job.poll() === null,
        stop: async () => {
          await killTree(job.pid);
          // `alive` is asked right after: give the exit a moment to be seen.
          await Promise.race([job.exited, wait(5_000)]);
          await jobs.close();
          releasePort();
        },
      };
    } catch (error) {
      if (spawnedJob !== null) {
        await killTree(spawnedJob.pid);
        await Promise.race([spawnedJob.exited, wait(5_000)]);
      }
      await jobs.close();
      releasePort();
      // Another program took the port between the look and the start: that is not the app's fault, so once more elsewhere.
      if (wantedPort === undefined && /EADDRINUSE|address already in use|port \d+ is (?:already )?in use/i.test(String(error))) {
        return start(20_000 + Math.floor(Math.random() * 20_000));
      }
      throw error;
    }
  };
  return { boot: () => start() };
}

/** A child started before the job held it escapes the job, so the tree is killed by id as well. */
async function killTree(pid: number): Promise<void> {
  if (process.platform === "win32") {
    await new Promise<void>((resolve) => {
      const killer = spawn("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
      killer.on("error", () => resolve());
      killer.on("close", () => resolve());
    });
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // Already gone.
  }
}
