import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  BINARY_CHUNK_BYTES,
  LocalSecretRedactor,
  NamedPipeClient,
  NamedPipeServer,
  SessionTokenStore,
  testPipePath,
} from "@ef-harness/ipc";
import { summarize } from "../stats.js";

export interface StartupIpcSloResult {
  coldBootMs: number;
  pipeP99Ms: number;
  streamThroughputMbps: number;
  pass: boolean;
  detail: string[];
}

interface LivePipe {
  readonly pipePath: string;
  readonly directory: string;
  readonly server: NamedPipeServer;
  readonly client: NamedPipeClient;
}

export async function certifySlo6StartupIpc(): Promise<StartupIpcSloResult> {
  const detail: string[] = [];
  const coldBootMs = await simulateColdBoot();
  const pipeSamples = await measureNamedPipeRoundTrip(128, 32);
  const pipeSummary = summarize(pipeSamples);
  const streamThroughputMbps = await measureStreamThroughput();
  if (!(coldBootMs < 800)) detail.push(`cold boot ${coldBootMs} ms >= 800`);
  if (!(pipeSummary.p99 < 5)) detail.push(`named-pipe p99 ${pipeSummary.p99} ms >= 5`);
  if (!(streamThroughputMbps >= 50)) detail.push(`stream throughput ${streamThroughputMbps} MB/s < 50`);
  if (process.platform !== "win32") {
    detail.push("logged: win32 named-pipe SDDL, Job Objects, DPAPI, and NSIS were not executed on this host");
  }
  const failures = detail.filter((line) => !line.startsWith("logged:"));
  return {
    coldBootMs,
    pipeP99Ms: pipeSummary.p99,
    streamThroughputMbps,
    pass: failures.length === 0,
    detail,
  };
}

async function simulateColdBoot(): Promise<number> {
  const started = performance.now();
  const live = await openEchoPipe();
  try {
    await live.client.request("harness.boot", { ready: true });
    if (process.platform !== "win32") {
      const mode = fs.statSync(live.pipePath).mode & 0o777;
      if (mode !== 0o600) throw new Error(`named pipe mode ${mode.toString(8)} is not 600`);
    }
  } finally {
    await closePipe(live);
  }
  return performance.now() - started;
}

async function measureNamedPipeRoundTrip(samples: number, warmup: number): Promise<readonly number[]> {
  const live = await openEchoPipe();
  const latencies: number[] = [];
  try {
    for (let index = 0; index < warmup + samples; index += 1) {
      const started = performance.now();
      await live.client.request("harness.ping", { index });
      if (index >= warmup) latencies.push(performance.now() - started);
    }
  } finally {
    await closePipe(live);
  }
  return latencies;
}

async function measureStreamThroughput(): Promise<number> {
  const live = await openEchoPipe();
  const chunk = new Uint8Array(Math.min(32 * 1024, BINARY_CHUNK_BYTES - 1));
  chunk.fill(0x5a);
  const iterations = 256;
  const expected = chunk.byteLength * iterations;
  let received = 0;
  try {
    const done = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("binary echo timed out")), 10_000);
      live.client.on("binary", (frame: { payload: Uint8Array }) => {
        received += frame.payload.byteLength;
        if (received >= expected) {
          clearTimeout(timer);
          resolve();
        }
      });
    });
    const started = performance.now();
    for (let index = 0; index < iterations; index += 1) {
      await live.client.sendBinary(1, chunk);
    }
    await done;
    const seconds = (performance.now() - started) / 1000;
    return seconds === 0 ? 0 : expected / (1024 * 1024) / seconds;
  } finally {
    await closePipe(live);
  }
}

async function openEchoPipe(): Promise<LivePipe> {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "ef-c78-perf-pipe-"));
  const pipePath = testPipePath();
  const tokenStore = new SessionTokenStore({
    directory,
    redactor: new LocalSecretRedactor(),
    logger: {
      debug: () => undefined,
      info: () => undefined,
      warn: () => undefined,
      error: () => undefined,
    },
  });
  const server = new NamedPipeServer({
    pipePath,
    tokenStore,
    daemonVersion: "0.0.0-c78",
    onRequest: () => ({ ok: true }),
  });
  server.on("binary", (frame: { streamId: number; payload: Uint8Array }, session: { sendBinary: (id: number, payload: Uint8Array) => Promise<void> }) => {
    void session.sendBinary(frame.streamId, frame.payload);
  });
  await server.listen();
  const client = new NamedPipeClient({
    pipePath,
    tokenPath: tokenStore.filePath,
    clientName: "c78-perf",
    clientVersion: "0.0.0",
  });
  await client.start();
  return { pipePath, directory, server, client };
}

async function closePipe(live: LivePipe): Promise<void> {
  await live.client.close();
  await live.server.close();
  fs.rmSync(live.directory, { recursive: true, force: true });
}
