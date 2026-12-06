// S1: Can the Bun sidecar of stock OpenCode v2.4.5 hold the harnessd named-pipe connection?
//
// Pass criterion (fusion plan section 10): the plugin does session.hello, snapshot.get and a long
// events.subscribe with no frame loss, judged by comparing as_of_seq with the daemon's own latest seq.
//
// What runs, all real: a real harnessd (built from this worktree, own profile dir, own pipe name, never the
// installed app's), a real stock opencode.exe v2.4.5 whose plugin opens the pipe from inside Bun, and a second
// Node client that drives real state changes (build.start / build.pauseAll) so events keep flowing.
// harnessd runs with EF_HARNESS_SIM_TASK=1: the EVENT SOURCE is the daemon's built-in simulated task (a
// named test double: a real event source needs a paid model key); every frame still crosses the real pipe.
//
// Usage: node s1-pipe-soak.mjs [durationSeconds=600] [eventsPerSecond=20]
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { makeRecorder, sleep, spikeRoot, startOpenCode, until } from "./lib/opencode-server.mjs";
import { connectPipe } from "./lib/pipe-rpc.mjs";

const durationSeconds = Number(process.argv[2] ?? 600);
const eventsPerSecond = Number(process.argv[3] ?? 20);
const repoRoot = path.resolve(spikeRoot, "..", "..");
const rec = makeRecorder(durationSeconds >= 600 ? "S1" : "S1-short");

// ---- the bridge is TypeScript; the stock OpenCode sidecar is Bun, which imports .ts (and the repo's real
// ipc frame codec it pulls in) natively, so there is no build step to fake.
const bundle = path.join(spikeRoot, "probe-plugin", "s1-pipe-bridge.ts");
const bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-spike-s1-"));
rec.check(
  "bridge source present (imports the repo's real FrameCodec and JSON-RPC helpers)",
  fs.existsSync(bundle),
);

// ---- isolated harnessd
const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-spike-profile-"));
const pipePath = `\\\\.\\pipe\\efharness-spike-${crypto.randomBytes(5).toString("hex")}`;
const daemonScript = path.join(repoRoot, "apps", "daemon", "dist", "bootstrap", "harnessd-main.js");
if (!fs.existsSync(daemonScript))
  throw new Error("build the daemon first: pnpm exec tsc -b apps/daemon");
const daemon = spawn(process.execPath, [daemonScript], {
  cwd: repoRoot,
  env: {
    ...process.env,
    EF_HARNESS_PROFILE: profileDir,
    EF_HARNESS_PIPE: pipePath,
    EF_HARNESS_SIM_TASK: "1",
    EF_HARNESS_SIM_STEP_MS: "3600000",
    EF_HARNESS_IDLE_MS: "7200000",
  },
  stdio: ["ignore", "pipe", "pipe"],
  windowsHide: true,
});
let daemonOut = "";
daemon.stdout.on("data", (d) => (daemonOut += d));
daemon.stderr.on("data", (d) => (daemonOut += d));
const tokenPath = path.join(profileDir, "session.token");
let oc;
let generator;
try {
  await until(
    "harnessd ready file",
    () => fs.existsSync(path.join(profileDir, "harnessd.ready.json")),
    { timeoutMs: 60_000 },
  );
  rec.check("isolated harnessd is up on its own pipe and profile (not the installed app's)", true, {
    pipePath,
    profileDir,
  });

  // Finding recorded for REPORT.md: @ef-harness/ipc NamedPipeClient cannot complete hello against this daemon.
  const stock = await import(
    pathToFileURL(path.join(repoRoot, "packages", "ipc", "dist", "index.js")).href
  );
  const stockClient = new stock.NamedPipeClient({
    pipePath,
    tokenPath,
    maxRetries: 1,
    backoffBaseMs: 10,
    backoffMaxMs: 20,
  });
  const stockErrors = [];
  stockClient.on("disconnected", (error) => stockErrors.push(String(error)));
  const stockResult = await stockClient.start().then(
    () => "connected",
    (error) => `failed: ${String(error)}`,
  );
  await stockClient.close().catch(() => undefined);
  rec.note("FINDING: @ef-harness/ipc NamedPipeClient against the current daemon", {
    result: stockResult,
    errors: stockErrors.slice(0, 2),
  });

  generator = await connectPipe({ pipePath, tokenPath });
  rec.check(
    "Node generator client: session.hello accepted",
    Boolean(generator.hello?.daemonVersion),
    generator.hello,
  );
  const startSnapshot = await generator.request("snapshot.get", {});
  rec.note("daemon seq before the run", {
    as_of_seq: startSnapshot.as_of_seq,
    epoch: startSnapshot.stream_epoch,
  });

  oc = await startOpenCode({
    extraEnv: { EF_HARNESS_PIPE: pipePath, EF_SPIKE_S1_MODULE: bundle },
  });
  await oc.api("GET", "/api/location");
  await until("plugin setup", () => oc.log().some((e) => e.kind === "setup.done"), {
    timeoutMs: 40_000,
  });
  const runtime = oc.log().find((e) => e.kind === "setup")?.runtime;
  rec.check(
    "the pipe is held by the Bun sidecar of stock OpenCode (not Node)",
    /^bun /.test(runtime ?? ""),
    runtime,
  );

  const smoke = await oc.api("POST", "/api/rpc/ef-spike/probePipe", { input: { pipePath } });
  rec.check(
    "Bun can connect to a Windows named pipe",
    smoke.json?.output?.connected === true,
    smoke.json?.output ?? smoke.text,
  );

  const started = await oc.api("POST", "/api/rpc/ef-spike/s1Start", {
    input: {
      pipePath,
      tokenPath,
      durationMs: durationSeconds * 1000,
      reconnectAt: 0.5,
      pingEveryMs: 30_000,
    },
  });
  rec.check("soak started inside the sidecar", started.status === 200, started.text.slice(0, 200));

  // ---- generator: a steady, real stream of state changes while the soak runs
  const intervalMs = Math.max(5, Math.round(1000 / eventsPerSecond));
  let toggles = 0;
  const produceUntil = Date.now() + Math.max(1000, durationSeconds * 1000 - 4000);
  const generatorLoop = (async () => {
    let running = false;
    while (Date.now() < produceUntil) {
      try {
        await generator.request(
          running ? "build.pauseAll" : "build.start",
          {},
          `spike-${process.pid}-${toggles}`,
        );
        running = !running;
        toggles += 1;
      } catch (error) {
        rec.note("generator request failed", String(error));
      }
      await sleep(intervalMs);
    }
  })();
  await generatorLoop;
  // the daemon's own authoritative sequence, read while the plugin is still connected and draining
  const finalSnapshot = await generator.request("snapshot.get", {});

  const deadline = Date.now() + (durationSeconds + 30) * 1000;
  let status;
  while (Date.now() < deadline) {
    await sleep(2000);
    const poll = await oc.api("POST", "/api/rpc/ef-spike/s1Status", { input: {} });
    status = poll.json?.output;
    if (status?.status === "done" || status?.status === "error") break;
  }

  const result = status?.result;
  rec.note("generator toggles issued", toggles);
  rec.check(
    "soak finished and reported",
    status?.status === "done" && !result?.error,
    result?.error ?? status?.status,
  );
  rec.check(
    "session.hello + snapshot.get + events.subscribe(live) succeeded in Bun",
    result?.resumeStatuses?.[0] === "live",
    result?.resumeStatuses,
  );
  rec.check(
    "no gap in event seq across the whole run",
    (result?.gaps ?? [1]).length === 0,
    result?.gaps?.slice(0, 5),
  );
  rec.check("no duplicated event delivered", result?.duplicates === 0, result?.duplicates);
  rec.check(
    "forced outage (pipe closed, events keep flowing) resumed from the last seen seq without loss",
    result?.reconnects === 1 && result?.resumeStatuses?.[1] === "live",
    result?.resumeStatuses,
  );
  const expected = finalSnapshot.as_of_seq - (result?.startedAtSeq ?? 0);
  rec.check(
    "every event the daemon produced reached the plugin: count matches the daemon's own seq",
    result?.eventsReceived === expected && result?.lastSeq === finalSnapshot.as_of_seq,
    {
      plugin: { received: result?.eventsReceived, lastSeq: result?.lastSeq },
      daemon: { startSeq: result?.startedAtSeq, finalSeq: finalSnapshot.as_of_seq, expected },
    },
  );
  rec.check("heartbeat pings survived", (result?.pingFailures ?? 1) === 0, {
    pings: result?.pings,
    failures: result?.pingFailures,
  });
  rec.note("run", {
    runtime: result?.runtime,
    elapsedMs: result?.elapsedMs,
    eventsReceived: result?.eventsReceived,
    maxBatch: result?.maxBatch,
    durationSeconds,
    eventsPerSecond,
  });
} catch (error) {
  rec.check("spike ran to completion", false, String(error?.stack ?? error));
} finally {
  const result = rec.finish({
    opencode: "v2.4.5 stock",
    daemonTail: daemonOut.split("\n").slice(-8),
  });
  try {
    generator?.close();
  } catch {
    // ignore
  }
  await oc?.stop();
  daemon.kill();
  await sleep(500);
  for (const dir of [profileDir, bundleDir]) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // leftover temp folders are harmless
    }
  }
  console.log(`\n${result.spike} verdict: ${result.verdict}`);
  process.exitCode = result.verdict === "pass" ? 0 : 1;
}
