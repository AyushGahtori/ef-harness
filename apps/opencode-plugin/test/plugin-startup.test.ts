import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import plugin from "../src/server/index.js";

// B6: plugin init with NO daemon listening must never hang the header. Nothing before `ctx.rpc.register` may wait on the
// daemon or on a host hook that may never answer. autoLaunch is off and the daemon entry is a path that does not exist,
// so no harnessd is spawned; the profile, pipe and log all live in a temp folder, never under %LOCALAPPDATA%.

type Setup = (ctx: unknown) => Promise<() => Promise<void>>;
type Handlers = { status: () => Promise<{ connected: boolean; backend: { state: string } }> };

const setup = (plugin as unknown as { setup: Setup }).setup;

function never<T>(): Promise<T> {
  return new Promise<T>(() => undefined);
}

function fakeCtx(temp: string, hostHangs: boolean) {
  const registered: { handlers?: Handlers; at?: number } = {};
  const started = Date.now();
  const host = <T>(value: T): Promise<T> => (hostHangs ? never<T>() : Promise.resolve(value));
  const ctx = {
    location: { directory: path.join(temp, "project") },
    options: {
      autoLaunch: false,
      profileDir: path.join(temp, "profile"),
      pipePath: `\\\\.\\pipe\\ef-startup-test-${process.pid}-${Date.now()}`,
      daemonEntry: path.join(temp, "missing-harnessd-main.js"),
      logFile: path.join(temp, "plugin.jsonl"),
    },
    storage: { get: async () => undefined, set: async () => undefined },
    session: {
      hook: (_name: string, _handler: unknown, _options?: unknown) => host(undefined),
      synthetic: async () => undefined,
      switchAgent: async () => undefined,
      form: { create: async () => undefined },
      generate: async () => undefined,
      fork: async () => undefined,
      create: async () => undefined,
    },
    aisdk: { hook: (_name: string, _handler: unknown, _options?: unknown) => host(undefined) },
    command: { transform: (_editor: unknown) => host(undefined) },
    provider: { transform: (_editor: unknown) => host(undefined) },
    agent: { transform: (_editor: unknown) => host(undefined) },
    rpc: {
      register: async (_rpc: unknown, handlers: Handlers) => {
        registered.handlers = handlers;
        registered.at = Date.now() - started;
        return { events: { emit: async () => undefined } };
      },
    },
    event: {
      subscribe: async function* () {
        await never<void>();
      },
    },
  };
  return { ctx, registered, started };
}

async function within<T>(work: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} did not settle within ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

let temp = "";
let dispose: (() => Promise<void>) | undefined;

beforeEach(() => {
  temp = fs.mkdtempSync(path.join(os.tmpdir(), "ef-startup-"));
  fs.mkdirSync(path.join(temp, "project"), { recursive: true });
});

afterEach(async () => {
  if (dispose) await dispose().catch(() => undefined);
  dispose = undefined;
  fs.rmSync(temp, { recursive: true, force: true });
});

describe("plugin init with no daemon (B6)", () => {
  for (const hostHangs of [false, true]) {
    it(`registers the RPC surface and answers status fast (host hooks hang: ${hostHangs})`, async () => {
      const { ctx, registered, started } = fakeCtx(temp, hostHangs);
      const init = setup(ctx);
      // (a) rpc.register is called within 2 s of init, even when a host hook never answers.
      await within(
        new Promise<void>((resolve) => {
          const poll = setInterval(() => {
            if (registered.handlers) {
              clearInterval(poll);
              resolve();
            }
          }, 10);
        }),
        2_000,
        "rpc.register",
      );
      expect(registered.at).toBeLessThan(2_000);
      void init.then((cleanup) => (dispose = cleanup)).catch(() => undefined);

      // (b) status resolves within 1 s with connected:false.
      const status = await within(registered.handlers!.status(), 1_000, "status");
      expect(status.connected).toBe(false);
      expect(["starting", "retrying", "failed"]).toContain(status.backend.state);

      // (c) the first plugin log line is written at init, before any await.
      const lines = fs.readFileSync(path.join(temp, "plugin.jsonl"), "utf8").trim().split("\n");
      expect(JSON.parse(lines[0] as string).kind).toBe("setup.enter");
      expect(lines.map((line) => JSON.parse(line).kind)).toContain("setup.start");
      expect(Date.now() - started).toBeLessThan(5_000);
    });
  }

  it("writes setup.failed with the stack to the log before rethrowing a throw during init (B7)", async () => {
    const { ctx } = fakeCtx(temp, false);
    // A host without rpc: the RPC registration throws inside init, after every other step.
    delete (ctx as { rpc?: unknown }).rpc;
    await expect(setup(ctx)).rejects.toThrow();
    const lines = fs.readFileSync(path.join(temp, "plugin.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
    expect(lines[0].kind).toBe("setup.enter");
    const failed = lines.find((line) => line.kind === "setup.failed");
    expect(failed).toBeDefined();
    expect(String(failed.stack)).toContain("TypeError");
  });

  it("starts the supervisor at init: supervisor.attempt is logged without any chat turn", async () => {
    const { ctx, registered } = fakeCtx(temp, false);
    void setup(ctx).then((cleanup) => (dispose = cleanup)).catch(() => undefined);
    await within(
      new Promise<void>((resolve) => {
        const poll = setInterval(() => {
          const logged = fs.existsSync(path.join(temp, "plugin.jsonl")) && fs.readFileSync(path.join(temp, "plugin.jsonl"), "utf8").includes("supervisor.attempt");
          if (logged) {
            clearInterval(poll);
            resolve();
          }
        }, 10);
      }),
      2_000,
      "supervisor.attempt",
    );
    expect(registered.handlers).toBeDefined();
  });
});
