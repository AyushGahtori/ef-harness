/**
 * Starting a project's own server: the shell line, the environment it gets, a free port, and waiting until it answers.
 * Preview (`project-dev-server.ts`) and the final audit's browser pass (`execution/app-boot-port.ts`) share it.
 */
import net from "node:net";
import type { SupervisedProcess } from "./ports.js";

/** A dev server with its bundler needs far more room than the fixture previews do. */
export const DEV_JOB_LIMITS = { memoryBytes: 4 * 1024 * 1024 * 1024, activeProcessLimit: 128 } as const;

export const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Ports given to a server of this process that may not listen on them yet. */
const leased = new Set<number>();

/**
 * A free port that no other server EF is starting was given. Two apps that name the same port are started at once
 * otherwise, and EF, asking after the slower one, would be answered by the other. Release it when the server is gone.
 */
export async function leaseLoopbackPort(wanted: number): Promise<{ readonly port: number; readonly release: () => void }> {
  for (let next = wanted; ; ) {
    const port = await freeLoopbackPort(next);
    if (!leased.has(port)) {
      leased.add(port);
      return { port, release: () => void leased.delete(port) };
    }
    next = 0;
  }
}

/**
 * The line that starts Vite or Next on the port EF picked. Their scripts name a port of their own (every app of EF's
 * starter names 3000), and PORT does not change it. Any other line is returned as it is.
 */
export function lineForPort(command: string, scripts: Readonly<Record<string, string>>, port: number): string {
  const run = /^(pnpm|npm) run ([\w:-]+)$/.exec(command);
  const script = run === null ? undefined : scripts[run[2]!];
  if (run === null || script === undefined || !/^(?:vite|next (?:dev|start))(?:\s[^&|;<>]*)?$/.test(script)) return command;
  const next = script.startsWith("next");
  const rest = script.replace(/\s(?:--port|-p)(?:\s+|=)\d+|\s--strictPort\b/g, "");
  return `${run[1] === "npm" ? "npx --no-install" : "pnpm exec"} ${rest} --port ${String(port)}${next ? "" : " --strictPort"}`;
}

/** The last lines a process wrote, for the person reading why it failed. */
export function outputTail(job: SupervisedProcess, chars = 2_000): string {
  return `${job.stdout()}\n${job.stderr()}`.replace(/\u001b\[[0-9;]*m/g, "").trim().slice(-chars);
}

function connects(port: number, host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host });
    const done = (value: boolean): void => {
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(500, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

/** The wanted port when nothing answers on it, else one the system picks. */
export async function freeLoopbackPort(wanted: number): Promise<number> {
  const listen = (port: number): Promise<number | null> =>
    new Promise((resolve) => {
      const server = net.createServer();
      server.once("error", () => resolve(null));
      server.listen(port, "127.0.0.1", () => {
        const address = server.address();
        const got = typeof address === "object" && address ? address.port : null;
        server.close(() => resolve(got));
      });
    });
  // A server on `::` or `0.0.0.0` does not always stop a loopback bind, so ask whether something answers too.
  if (wanted !== 0 && !(await connects(wanted, "127.0.0.1")) && !(await connects(wanted, "::1")) && (await listen(wanted)) !== null) return wanted;
  const picked = await listen(0);
  if (picked === null) throw new Error("no free port on this computer");
  return picked;
}

/** The address a dev server printed ("Local: http://localhost:5173/"), or null. */
export function printedAddress(output: string): string | null {
  const plain = output.replace(/\u001b\[[0-9;]*m/g, "");
  const found = /https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):(\d{2,5})/.exec(plain);
  if (!found) return null;
  const host = found[1] === "0.0.0.0" || found[1] === "[::]" ? "127.0.0.1" : found[1] === "[::1]" ? "localhost" : found[1]!;
  return `http://${host}:${found[2]!}`;
}

/** The daemon's own settings and anything that looks like a credential stay out of the project's server. */
export function serverEnv(port: number): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined || /^EF_HARNESS_|API_?KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL/i.test(key)) continue;
    env[key] = value;
  }
  return { ...env, PORT: String(port), HOSTNAME: "127.0.0.1", HOST: "127.0.0.1", BROWSER: "none", FORCE_COLOR: "0", CI: "1" };
}

export function shellLine(line: string): { readonly command: string; readonly args: readonly string[] } {
  // pnpm and npm are .cmd shims on Windows, and only a shell can start those.
  return process.platform === "win32"
    ? { command: process.env.ComSpec ?? "cmd.exe", args: ["/d", "/s", "/c", line] }
    : { command: "/bin/sh", args: ["-c", line] };
}

/**
 * Waits until the server answers on the address it printed, else on `port`, and returns that origin. An answer below
 * 500 counts at once; a server that only ever says 500 is returned at the deadline, so its error page can be read.
 */
export async function waitForServer(job: SupervisedProcess, port: number, command: string, timeoutMs: number): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  let failing: string | null = null;
  while (Date.now() < deadline) {
    if (job.poll()) throw new Error(`\`${command}\` stopped before it answered:\n${outputTail(job)}`);
    const printed = printedAddress(`${job.stdout()}\n${job.stderr()}`);
    for (const origin of printed === null ? [`http://127.0.0.1:${port}`, `http://localhost:${port}`] : [printed]) {
      const status = await fetch(`${origin}/`, { signal: AbortSignal.timeout(5_000), redirect: "manual" }).then(
        (response) => response.status,
        () => null,
      );
      if (status !== null && status < 500) return origin;
      if (status !== null) failing = origin;
    }
    await wait(250);
  }
  if (failing !== null) return failing;
  throw new Error(`\`${command}\` did not answer in ${String(Math.round(timeoutMs / 1000))} seconds:\n${outputTail(job)}`);
}
