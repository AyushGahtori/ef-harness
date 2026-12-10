// Test helper (not a test file): a thin wrapper over the shared kit's `inProcessDaemon`. The kit boots the daemon in this
// process and owns its teardown; this file adds only what the multi-window tests need: more authenticated pipe clients,
// the session token, and the shutdown receipt and settle helpers. Nothing spawns.
import fs from "node:fs";
import path from "node:path";
import type { InProcessDaemonOptions } from "../../../../packages/test-kit/src/daemon.js";
import type { HarnessDaemon } from "../../src/bootstrap/daemon-server.js";
import type { ModelGateway } from "../../src/models/model-gateway.js";
import type { TierAvailabilityProbe } from "@ef-harness/sandbox";
import { readSessionToken } from "../../src/bootstrap/session-token.js";
import { PipeClient } from "./pipe-client.js";

export interface InProcessOptions {
  readonly profile?: string;
  readonly pipe?: string;
  readonly version?: string;
  readonly simTask?: boolean;
  readonly simStepMs?: number;
  readonly idleMs?: number;
  readonly handshakeMs?: number;
  readonly largeDiffBytes?: number;
  readonly diffNote?: string;
  /** Use the daemon's own model gateway (it reads EF_HARNESS_CHAT_BASE_URL). Default: the kit's fake gateway. */
  readonly realGateway?: boolean;
  readonly sandboxProbe?: TierAvailabilityProbe;
  readonly sandboxProbeTimeoutMs?: number;
  readonly sandboxTier?: string;
  readonly probeOnStartup?: boolean;
}

export interface InProcess {
  readonly profile: string;
  readonly pipe: string;
  readonly raw: HarnessDaemon;
  /** The session token the daemon wrote for this profile. */
  token(): string;
  /** A new authenticated pipe client. Closed by `stop()` if the test did not close it. */
  connect(): Promise<PipeClient>;
  /** Closes the extra clients, then stops the daemon through the kit. */
  stop(): Promise<void>;
}

/** Idle shutdown is set far away unless a test asks for it: the daemon's own timer must not fire on its own. */
const FAR_AWAY_MS = 3_600_000;

export async function bootInProcess(options: InProcessOptions = {}): Promise<InProcess> {
  const [{ inProcessDaemon }, { ensureDaemonBundle }] = await Promise.all([
    import("@ef-harness/test-kit"),
    import("../../../../packages/test-kit/src/daemon-bundle.js"),
  ]);
  await ensureDaemonBundle();
  const kit = await inProcessDaemon({
    ...(options.profile === undefined ? {} : { profileDir: options.profile }),
    ...(options.pipe === undefined ? {} : { pipePath: options.pipe }),
    daemonVersion: options.version ?? "0.0.0",
    simTask: options.simTask ?? false,
    simStepMs: options.simStepMs ?? 0,
    idleMs: options.idleMs ?? FAR_AWAY_MS,
    handshakeMs: options.handshakeMs ?? 2_000,
    diffNote: options.diffNote ?? "worker note: grouped print rows",
    largeDiffBytes: options.largeDiffBytes ?? 0,
    // A null gateway falls through the daemon's `??` to the real model gateway; undefined would keep the kit's fake.
    ...(options.realGateway ? { modelGateway: null as unknown as ModelGateway } : {}),
    ...(options.sandboxProbe === undefined ? {} : { sandboxProbe: options.sandboxProbe }),
    ...(options.sandboxProbeTimeoutMs === undefined ? {} : { sandboxProbeTimeoutMs: options.sandboxProbeTimeoutMs }),
    ...(options.sandboxTier === undefined ? {} : { sandboxTier: options.sandboxTier }),
    ...(options.probeOnStartup === undefined ? {} : { probeOnStartup: options.probeOnStartup }),
  } as InProcessDaemonOptions);
  const profile = kit.profileDir;
  const pipe = kit.pipePath;
  const clients = new Set<PipeClient>();
  const token = (): string => readSessionToken(path.join(profile, "session.token"));
  return {
    profile,
    pipe,
    raw: kit.raw,
    token,
    connect: async () => {
      const client = await PipeClient.connect(pipe, token());
      clients.add(client);
      return client;
    },
    stop: async () => {
      for (const client of clients) client.close();
      clients.clear();
      await kit.close();
    },
  };
}

/** The shutdown receipt the daemon writes into its profile when it stops. */
export function shutdownReceipt(profile: string): { reason: string; readersClosed: number; closed: string[] } {
  return JSON.parse(fs.readFileSync(path.join(profile, "harnessd.shutdown.json"), "utf8")) as {
    reason: string;
    readersClosed: number;
    closed: string[];
  };
}

/** Waits (by turns of the event loop, not by time) until `check` passes. Bounded, so a missing effect still fails. */
export async function settle(check: () => boolean, turns = 200): Promise<boolean> {
  for (let i = 0; i < turns; i += 1) {
    if (check()) return true;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  return check();
}
