#!/usr/bin/env node
// Where the backend's start-up time goes on this computer: PowerShell, compiling the pipe lock, and the real backend's
// own steps. Prints numbers only and changes nothing. Run after `pnpm build` and the daemon's bundle.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const BUNDLE = path.join(ROOT, "apps", "daemon", "dist-bundle", "harnessd.mjs");
const SCRIPT = path.join(ROOT, "packages", "ipc", "src", "transport", "windows-pipe-acl.ps1");
// The built file by path: this script is in no package, so the name does not resolve from here.
const { FrameCodec } = await import(new URL("../../apps/daemon/dist/bootstrap/frame-codec.js", import.meta.url).href);
const work = fs.mkdtempSync(path.join(os.tmpdir(), "ef-boot-"));
const windows = process.platform === "win32";
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toLowerCase() !== "psmodulepath"));
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const say = (what, values) => console.log(`BOOT ${what}: ${values.map((value) => `${String(Math.round(value))} ms`).join(", ")}`);

function timed(command, args) {
  const started = performance.now();
  spawnSync(command, args, { env, windowsHide: true, stdio: "ignore" });
  return performance.now() - started;
}

/** From starting the script until it says it is ready for the first request. */
function untilReady(script) {
  return new Promise((resolve, reject) => {
    const started = performance.now();
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, String(process.pid)], { env, windowsHide: true, stdio: ["pipe", "pipe", "inherit"] });
    child.stdout.on("data", (data) => {
      if (!String(data).includes("READY")) return;
      resolve(performance.now() - started);
      child.stdin.end("QUIT\n");
    });
    child.once("exit", (code) => reject(new Error(`the script ended with ${String(code)} before it was ready`)));
  });
}

const thrice = async (run) => [await run(), await run(), await run()];

if (windows) {
  say("powershell alone", await thrice(() => timed("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "exit"])));
  say("pipe lock script until ready (compiles C#)", await thrice(() => untilReady(SCRIPT)));
  const source = fs.readFileSync(SCRIPT, "utf8");
  const code = /\$code = @'\r?\n([\s\S]*?)\r?\n'@/.exec(source)?.[1];
  const dll = path.join(work, "lock.dll");
  const cs = path.join(work, "lock.cs");
  fs.writeFileSync(cs, code ?? "");
  say("compile the lock to a file once", [timed("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `Add-Type -Path '${cs}' -OutputAssembly '${dll}' -OutputType Library`])]);
  const kept = path.join(work, "kept.ps1");
  fs.writeFileSync(kept, source.replace("Add-Type -TypeDefinition $code", `Add-Type -Path '${dll}'`));
  say("pipe lock script until ready (compiled file kept)", await thrice(() => untilReady(kept)));
}
say("node alone", await thrice(() => timed(process.execPath, ["-e", "0"])));

/** The few lines of the backend's protocol these two calls need. */
function connect(pipe) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(pipe);
    const codec = new FrameCodec();
    const waiting = new Map();
    let next = 0;
    socket.on("data", (chunk) => {
      for (const frame of codec.push(chunk)) {
        const message = JSON.parse(Buffer.from(frame.payload).toString("utf8"));
        if (message.error) waiting.get(message.id)?.[1](new Error(message.error.message));
        else waiting.get(message.id)?.[0](message.result);
        waiting.delete(message.id);
      }
    });
    socket.once("error", reject);
    socket.on("close", () => {
      for (const [, fail] of waiting.values()) fail(new Error("the pipe closed before the answer"));
      waiting.clear();
    });
    socket.once("connect", () =>
      resolve({
        request: (method, params) =>
          new Promise((done, fail) => {
            next += 1;
            const limit = setTimeout(() => fail(new Error(`no answer to ${method} within 30 s`)), 30_000);
            waiting.set(next, [(value) => (clearTimeout(limit), done(value)), (error) => (clearTimeout(limit), fail(error))]);
            socket.write(FrameCodec.encodeJson(Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: next, method, params }))));
          }),
        end: () => socket.destroy(),
      }),
    );
  });
}

/** The real backend: from starting the process until its pipe answers, with the moments its own log names. */
async function backend(profile, label, extra = {}, quiet = false, stderr = "ignore") {
  const note = quiet ? () => undefined : say;
  const pipe = windows ? `\\\\.\\pipe\\efh-boot-${String(process.pid)}-${label.split(" ")[0]}` : path.join(work, `${label.split(" ")[0]}.sock`);
  const startedAt = Date.now();
  const child = spawn(process.execPath, [BUNDLE], {
    env: { ...process.env, EF_HARNESS_PROFILE: profile, EF_HARNESS_PIPE: pipe, EF_HARNESS_IDLE_MS: "600000", EF_STARTUP_TRACE: "1", ...extra },
    windowsHide: true,
    stdio: ["ignore", "ignore", stderr],
  });
  // A backend that ends by itself here is a finding: say how it ended and what it wrote.
  let stopping = false;
  child.once("exit", (code, signal) => {
    if (stopping) return;
    const log = path.join(profile, "logs", "harnessd.jsonl");
    console.log(`BOOT ${label}: the backend ended by itself, code ${String(code)}, signal ${String(signal)}`);
    if (fs.existsSync(log)) for (const line of fs.readFileSync(log, "utf8").split("\n").slice(-6)) console.log(`BOOT   ${line.slice(0, 600)}`);
  });
  let answered;
  try {
    // As the window does it: one connection for one hello, and a new one when that fails.
    let channel;
    for (;;) {
      channel = await connect(pipe).catch(() => undefined);
      if (channel) {
        answered ??= Date.now() - startedAt;
        const token = fs.readFileSync(path.join(profile, "session.token"), "utf8").trim();
        const refused = await channel.request("session.hello", { token, protocol: "1.1", client: { name: "boot", version: "0" } }).then(
          () => undefined,
          (error) => error,
        );
        if (!refused) break;
        console.log(`BOOT ${label}: a hello failed after ${String(Date.now() - startedAt)} ms: ${refused.message}`);
        channel.end();
      }
      if (Date.now() - startedAt > 90_000) throw new Error(`${label}: the backend did not answer in 90 s`);
      await sleep(20);
    }
    note(`${label}: pipe answers after`, [answered]);
    note(`${label}: first call answered after`, [Date.now() - startedAt]);
    await channel.end();
  } finally {
    // Stopped the way Windows stops it, on every system, after what it does once it listens has had time to happen.
    // Long enough for the databases to open and for the write a second after listening.
    await sleep(4_000);
    stopping = child.exitCode === null;
    child.kill("SIGKILL");
    if (child.exitCode === null && child.signalCode === null) await new Promise((done) => child.once("exit", done));
  }
  if (quiet) return answered;
  const log = path.join(profile, "logs", "harnessd.jsonl");
  if (fs.existsSync(log)) {
    for (const line of fs.readFileSync(log, "utf8").split("\n").filter(Boolean)) {
      const entry = JSON.parse(line);
      if (entry.ts >= startedAt) console.log(`BOOT ${label}: +${String(entry.ts - startedAt)} ms ${String(entry.msg)}`);
    }
  }
  const trace = path.join(profile, "logs", "startup-trace.log");
  if (fs.existsSync(trace)) {
    for (const line of fs.readFileSync(trace, "utf8").split("\n").filter(Boolean)) {
      const [when, , thread, ...step] = line.split(" ");
      if (Date.parse(when) >= startedAt) console.log(`BOOT ${label}: +${String(Date.parse(when) - startedAt)} ms [${thread}] ${step.join(" ")}`);
    }
  }
}

const profile = fs.mkdtempSync(path.join(work, "profile-"));
await backend(profile, "first start");
await backend(profile, "second start");
// Does Node's kept compiled code pay? One start fills the cache, then starts without and with it take turns, so that a
// slow moment of the computer hits both. Each uses the same profile.
const kept = { NODE_COMPILE_CACHE: path.join(work, "compile-cache") };
await backend(profile, "fill the cache", kept);
const without = [];
const cached = [];
for (let turn = 0; turn < 7; turn += 1) {
  without.push(await backend(profile, `without ${String(turn)}`, {}, true));
  cached.push(await backend(profile, `cached ${String(turn)}`, kept, true));
}
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
say("pipe answers, no cache (7 starts)", without);
say("pipe answers, cache (7 starts)", cached);
say("median without, median with", [median(without), median(cached)]);

// Whether Node takes the kept code for the bundle or throws it away.
const told = path.join(work, "told.log");
const out = fs.openSync(told, "w");
await backend(profile, "cached told", { ...kept, NODE_DEBUG_NATIVE: "COMPILE_CACHE" }, true, out);
fs.closeSync(out);
for (const line of fs.readFileSync(told, "utf8").split("\n").filter((l) => /harnessd(-app)?\.mjs/.test(l))) {
  console.log(`BOOT ${line.replace(/(file:\/\/|[A-Z]:)\S*harnessd(-app)?\.mjs/g, "the bundle$2").replace(/(from|to) \S+/g, "$1 ...")}`);
}
