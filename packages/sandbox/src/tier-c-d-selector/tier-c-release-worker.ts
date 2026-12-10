import { spawn, type ChildProcess } from "node:child_process";
import { workerData, type MessagePort } from "node:worker_threads";

/**
 * Warm PowerShell lane for synchronous Tier C releases. This is a real file on purpose: the same logic used to be
 * an `eval` worker that called `require`. Under `"type": "module"` that throws inside the worker, the throw is an
 * uncaught worker error, and the daemon's crash handler exits. A worker failure is reported on the message port
 * and the shared flag is woken, so the caller fails that release only.
 */
interface ReleaseItem {
  readonly path: string;
  readonly isDirectory: boolean;
}

interface ReleaseRequest {
  readonly id: number;
  readonly scriptPath: string;
  readonly powershell: string;
  readonly items: readonly ReleaseItem[];
}

interface ReleaseWorkerData {
  readonly port: MessagePort;
  readonly flag: Int32Array;
  readonly fault: string;
}

const data = workerData as ReleaseWorkerData;
const port = data.port;
const flag = data.flag;
const NL = "\n";

let child: ChildProcess | null = null;
let laneScript: string | null = null;
let ready: Promise<void> | null = null;
let buffer = "";
let activeId = 0;
let reporting = false;
const pending = new Map<number, (value: { ok: boolean; result?: unknown; error?: string }) => void>();

function wake(): void {
  Atomics.store(flag, 0, 1);
  Atomics.notify(flag, 0);
}

/** Tells the parent this lane died, and wakes it. Never rethrows: a second failure must not become uncaught. */
function reportFatal(error: unknown): void {
  if (reporting) return;
  reporting = true;
  const message = error instanceof Error ? error.message : String(error);
  try {
    port.postMessage({ id: activeId, ok: false, error: message, fatal: true });
  } catch {
    // The parent may already have dropped the port.
  }
  wake();
  reporting = false;
}

process.on("uncaughtException", (error) => {
  reportFatal(error);
});
process.on("unhandledRejection", (reason) => {
  reportFatal(reason);
});

function failAll(error: string): void {
  for (const done of pending.values()) done({ ok: false, error });
  pending.clear();
}

function startLane(scriptPath: string, powershell: string): void {
  laneScript = scriptPath;
  buffer = "";
  const proc = spawn(
    powershell,
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", scriptPath, "-Serve"],
    { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] },
  );
  child = proc;
  proc.stdin?.on("error", () => undefined);
  proc.stderr?.resume();
  if (proc.stdout === null) {
    throw new Error("Tier C release lane is missing stdout");
  }
  proc.stdout.setEncoding("utf8");
  ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (child === proc) child = null;
      try {
        proc.kill();
      } catch {
        // The process may already be gone.
      }
      reject(new Error("Tier C release lane did not become ready"));
    }, 90_000);
    const giveUp = (message: string): void => {
      clearTimeout(timer);
      if (child === proc) child = null;
      failAll(message);
      reject(new Error(message));
    };
    proc.stdout?.on("data", (chunk: string) => {
      buffer += chunk;
      let at = buffer.indexOf(NL);
      while (at !== -1) {
        const line = buffer.slice(0, at).trim();
        buffer = buffer.slice(at + 1);
        at = buffer.indexOf(NL);
        if (line.length === 0) continue;
        let message: { ready?: boolean; id?: number; result?: unknown } | null = null;
        try {
          message = JSON.parse(line) as { ready?: boolean; id?: number; result?: unknown };
        } catch {
          continue;
        }
        if (message.ready === true) {
          clearTimeout(timer);
          resolve();
          continue;
        }
        if (typeof message.id !== "number") continue;
        const done = pending.get(message.id);
        if (done) {
          pending.delete(message.id);
          done({ ok: true, result: message.result });
        }
      }
    });
    proc.on("error", (error) => {
      giveUp(error instanceof Error ? error.message : String(error));
    });
    proc.on("exit", (code) => {
      giveUp(`Tier C release lane exited with code ${String(code)}`);
    });
  });
  ready.catch(() => undefined);
}

async function release(request: ReleaseRequest): Promise<{ ok: boolean; result?: unknown; error?: string }> {
  if (child === null || laneScript !== request.scriptPath) {
    if (child !== null) child.kill();
    startLane(request.scriptPath, request.powershell);
  }
  await ready;
  return new Promise((resolve) => {
    pending.set(request.id, resolve);
    const stdin = child?.stdin;
    if (stdin === null || stdin === undefined) {
      resolve({ ok: false, error: "Tier C release lane has no stdin" });
      return;
    }
    stdin.write(`${JSON.stringify({ id: request.id, action: "release", items: request.items })}${NL}`);
  });
}

port.on("message", (request: ReleaseRequest) => {
  activeId = request.id;
  // Test seam: throw after the worker is up so the parent can prove a worker fault does not kill the process.
  if (data.fault === "throw-uncaught") {
    setImmediate(() => {
      throw new Error("forced tier c release worker failure");
    });
    return;
  }
  void handle(request);
});

async function handle(request: ReleaseRequest): Promise<void> {
  let response: { ok: boolean; result?: unknown; error?: string };
  try {
    response = await release(request);
  } catch (error) {
    response = { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
  try {
    port.postMessage({ id: request.id, ok: response.ok, result: response.result, error: response.error });
  } catch {
    // The parent may have abandoned this lane.
  }
  wake();
}
