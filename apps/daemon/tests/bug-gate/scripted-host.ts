// Test helper: the backend from source, in this process, driven over its named pipe the way the plugin drives it, with a
// scripted stand-in registered as the model host. No network and no paid call: every model request arrives here.
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { RpcChannel, uniquePipe } from "@ef-harness/test-kit";
import { createHarnessDaemon } from "../../src/bootstrap/daemon-server.js";
import { readSessionToken } from "../../src/bootstrap/session-token.js";
import { GATEWAY_ROLES } from "../../src/models/model-gateway.js";
import { goodAnswer } from "./good-model.js";

export interface ModelRequest {
  readonly role: string;
  readonly text: string;
  /** The conversation turns alone, for the stages whose input is one JSON turn. */
  readonly turns: readonly string[];
}

export type Said = { readonly text: string; readonly finishReason?: string } | { readonly error: string } | "silent";

/** What the stand-in does with a request. `undefined` leaves it to the well-behaved model. */
export type Answer = (request: ModelRequest) => Said | undefined;

/** The host.request params the stand-in reads: the role and the layout of the stage prompt. */
interface HostRequestPayload {
  readonly role: string;
  readonly layout: {
    readonly role: string;
    readonly stageGuide?: string;
    readonly history: readonly { readonly text?: unknown }[];
    readonly volatile: readonly { readonly text?: unknown }[];
  };
}

export interface BusEvent {
  readonly type: string;
  readonly payload: Record<string, unknown>;
}

export interface RunOptions {
  answer?: Answer;
  /** The backend as its own process, from this built file, so that a test can kill it. */
  processFrom?: string;
  /** No role is given a model of this host: the test sets up its own connection. A request still arrives here. */
  noHostRoles?: boolean;
}

/** Starts the backend process and waits for its pipe. Only ever stopped through the handle returned here. */
async function startProcess(main: string, profileDir: string, pipePath: string): Promise<{ child: ChildProcess; channel: RpcChannel }> {
  const child = spawn(process.execPath, [main], {
    env: { ...process.env, EF_HARNESS_PROFILE: profileDir, EF_HARNESS_PIPE: pipePath, EF_HARNESS_IDLE_MS: "3600000", EF_HARNESS_PROBE_ON_STARTUP: "0" },
    stdio: "ignore",
    windowsHide: true,
  });
  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      return { child, channel: await RpcChannel.connect(pipePath) };
    } catch (error) {
      if (Date.now() > deadline) {
        child.kill("SIGKILL");
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}

const exited = (child: ChildProcess): Promise<unknown> =>
  child.exitCode !== null || child.signalCode !== null ? Promise.resolve() : new Promise((resolve) => child.once("exit", resolve));

export async function bootRun(options: RunOptions = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-gate-"));
  const profileDir = path.join(root, "profile");
  const workspaceDir = path.join(root, "workspace");
  fs.mkdirSync(profileDir);
  fs.mkdirSync(workspaceDir);
  return connect(root, options);
}

async function connect(root: string, options: RunOptions) {
  const profileDir = path.join(root, "profile");
  const workspaceDir = path.join(root, "workspace");
  const pipePath = uniquePipe("ef-gate");
  let daemon: ReturnType<typeof createHarnessDaemon> | undefined;
  let child: ChildProcess | undefined;
  let channel: RpcChannel;
  if (options.processFrom !== undefined) {
    ({ child, channel } = await startProcess(options.processFrom, profileDir, pipePath));
  } else {
    daemon = createHarnessDaemon({
      profileDir,
      pipePath,
      daemonVersion: "0.0.0",
      idleMs: 3_600_000,
      handshakeMs: 2_000,
      simTask: false,
      simStepMs: 0,
      diffNote: "unused",
      largeDiffBytes: 0,
      probeOnStartup: false,
    });
    await daemon.start();
    channel = await RpcChannel.connect(pipePath);
  }
  const call = (method: string, params: Record<string, unknown> = {}, opId?: string) => channel.request(method, params, opId);
  await call("session.hello", {
    token: readSessionToken(path.join(profileDir, "session.token")),
    protocol: "1.1",
    client: { name: "gate", version: "0" },
  });

  const events: BusEvent[] = [];
  const requests: ModelRequest[] = [];
  const stand = { answer: options.answer };
  channel.onNotification((method, params) => {
    if (method === "events.batch") events.push(...((params as { events?: BusEvent[] }).events ?? []));
    if (method !== "host.request") return;
    const { requestId, params: payload } = params as { requestId: string; params: HostRequestPayload };
    const layout = payload.layout;
    const turns = [...layout.history, ...layout.volatile].map((message) => String(message.text));
    const request = { role: String(payload.role), text: [layout.role, layout.stageGuide, ...turns].join("\n"), turns };
    requests.push(request);
    const said = stand.answer?.(request) ?? goodAnswer(request);
    if (said === "silent") return;
    const body =
      "error" in said
        ? { requestId, ok: false, error: { message: said.error } }
        : { requestId, ok: true, result: { text: said.text, finishReason: ("finishReason" in said ? said.finishReason : undefined) ?? "stop", tokens: { input: 1, output: 1 } } };
    void call("host.respond", body).catch(() => undefined);
  });
  await call("events.subscribe", { since_seq: 0 });
  await call("host.register", { capabilities: ["models"], kind: "opencode" });
  if (options.noHostRoles !== true) await call("models.roles.set", { roles: Object.fromEntries(GATEWAY_ROLES.map((role) => [role, "opencode:test/scripted"])) });

  const stop = async (): Promise<void> => {
    await daemon?.shutdown("test");
    await channel.end().catch(() => undefined);
    if (child) {
      child.kill("SIGKILL");
      await exited(child);
    }
  };
  return {
    root,
    stop,
    workspaceDir,
    call,
    events,
    requests,
    idea: "Build a small web app where my team posts a daily standup note and reads the others. Keep everything in the browser.",
    /** Changes how the stand-in behaves from the next request on; `undefined` makes it well-behaved again. */
    behave: (answer: Answer | undefined): void => {
      stand.answer = answer;
    },
    /** Closes the backend and starts it again on the same folders. */
    reopen: async () => {
      await stop();
      return connect(root, options);
    },
    /** Kills the backend process this run started, with no shutdown code, and starts it again on the same folders. */
    crash: async () => {
      if (!child) throw new Error("only a backend in its own process can be killed");
      child.kill("SIGKILL");
      await exited(child);
      await channel.end().catch(() => undefined);
      return connect(root, options);
    },
    close: async (): Promise<void> => {
      await call("build.stop", {}, `close-${String(Date.now())}`).catch(() => undefined);
      await stop();
      try {
        fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      } catch {
        // Windows can hold a worktree open for a moment; the folder then stays in the temp folder.
      }
    },
  };
}

export type GateRun = Awaited<ReturnType<typeof bootRun>>;
