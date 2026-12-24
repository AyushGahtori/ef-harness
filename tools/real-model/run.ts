/**
 * Interactive driver for EF Harness backed by the local real-model relay.
 *
 * Subcommands:
 *   start  --dir <runDir> [--title <name>] [--port <relayPort>] [--open-existing]
 *          Boots relay + EF daemon on a temporary profile/pipe/workspace, configures a custom
 *          loopback connection pointing at the relay, creates (or opens) the project, and exposes
 *          a local control server so other subcommands can play the user without blocking.
 *   status --dir <runDir>   Shows pending model requests, phase, open cards, plan & build state.
 *   send   --dir <runDir> --text "<message>"   Sends a chat message (async; returns immediately).
 *   answer --dir <runDir> --question <id> [--option <optId> ...] [--text "<freeText>"]
 *   accept-recommended --dir <runDir> [--batch <batchId>]
 *   plan   --dir <runDir>   Prints the current plan summary and tasks.
 *   start-build --dir <runDir>   Approves the plan and clicks Start build.
 *   rpc    --dir <runDir> --method <name> [--params '<json>'] [--sync]
 *   stop   --dir <runDir>   Cleanly stops build, daemon, relay, and control server.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import type { RealModelRelayHandle } from "./relay.js";

interface SessionInfo {
  readonly runDir: string;
  readonly profileDir: string;
  readonly workspaceDir: string;
  readonly pipePath: string;
  readonly relayUrl: string;
  readonly controlUrl: string;
  readonly pid: number;
  readonly title: string;
}

interface ActionRecord {
  readonly id: string;
  readonly method: string;
  readonly params: Record<string, unknown>;
  readonly startedAt: string;
  status: "running" | "done" | "error";
  finishedAt?: string;
  result?: unknown;
  error?: string;
}

class LocalBrokerKeyVault {
  private readonly vault: any;
  private readonly projectId: string;
  constructor(vault: any, projectId: string) {
    this.vault = vault;
    this.projectId = projectId;
  }

  async storeSecret(input: {
    readonly secretId: string;
    readonly plaintext: string;
    readonly providerHint: string;
    readonly envScope: "test" | "dev" | "staging" | "prod";
  }) {
    const saved = await this.vault.storeSecret({
      projectId: this.projectId,
      envScope: input.envScope,
      name: `API_KEY_${input.secretId.replace(/[^A-Za-z0-9_]/g, "_")}`,
      value: input.plaintext,
      providerHint: input.providerHint,
      secretId: input.secretId,
    });
    return {
      secretId: saved.secretId,
      name: saved.name,
      providerHint: saved.providerHint ?? input.providerHint,
      envScope: saved.envScope,
      lastFourMasked: saved.lastFourMasked,
      createdAt: saved.createdAt,
      rotatedAt: saved.rotatedAt ?? saved.createdAt,
    };
  }

  async rotate(secretId: string, plaintext: string) {
    const saved = await this.vault.rotate(secretId, plaintext);
    return {
      secretId: saved.metadata.secretId,
      name: saved.metadata.name,
      providerHint: saved.metadata.providerHint ?? "",
      envScope: saved.metadata.envScope,
      lastFourMasked: saved.metadata.lastFourMasked,
      createdAt: saved.metadata.createdAt,
      rotatedAt: saved.metadata.rotatedAt ?? saved.metadata.createdAt,
    };
  }

  readPlaintextForKernel(secretId: string): Promise<string> {
    return this.vault.readPlaintextForKernel(secretId);
  }

  async deleteSecret(secretId: string): Promise<void> {
    await this.vault.deleteSecret(secretId);
  }

  async has(secretId: string): Promise<boolean> {
    return (await this.vault.readSecret(secretId)) !== null;
  }

  readAtRestBytes(): Uint8Array {
    return new Uint8Array();
  }
}

async function configureProfileForRelay(profileDir: string, relayUrl: string, mode: "host" | "custom"): Promise<void> {
  const { WindowsDpapiSecretsVault } = await import("../../packages/governor/dist/index.js");
  const {
    ApiConnectionManager,
    ApiKeyGlobalDbConnections,
    LocalBudgetLedger,
    ZeroTokenApiKeyValidator,
  } = await import("../../packages/providers/dist/index.js");
  const { openHarnessDatabases } = await import("../../apps/daemon/dist/bootstrap/databases.js");
  const { globalDatabasePath, stateDatabasePath } = await import("../../apps/daemon/dist/bootstrap/paths.js");
  const { BUILD_CREW_SETTING } = await import("../../apps/daemon/dist/execution/build-crew.js");
  const opened = openHarnessDatabases(globalDatabasePath(profileDir), stateDatabasePath(profileDir), "real-model-setup");
  try {
    const vault = new WindowsDpapiSecretsVault({
      global: opened.broker,
      state: opened.project,
      vaultDir: path.join(profileDir, "vault"),
    });
    const connections = new ApiKeyGlobalDbConnections(profileDir, opened.broker);
    const manager = new ApiConnectionManager({
      vault: new LocalBrokerKeyVault(vault, "m1"),
      connections,
      ledger: new LocalBudgetLedger(),
      validator: new ZeroTokenApiKeyValidator({
        transport: {
          async request() {
            throw new Error("offline setup");
          },
        },
      }),
    });

    // Clear any prior connections so host mode never accidentally picks a key (or custom gets the new relay URL).
    for (const existing of manager.list()) {
      await manager.delete(existing.connectionId);
    }

    if (mode === "custom") {
      const saved = await manager.savePastedKey({
        rawKey: "sk-real-model-relay-0001",
        label: "Real Model Relay",
        providerOverride: "custom",
        customBaseUrl: relayUrl,
        offline: true,
      });
      if (saved.outcome !== "saved") {
        throw new Error(`Failed to save custom relay connection: ${JSON.stringify(saved)}`);
      }
    }

    // Keep coding concurrency at 1 agent for 16 GB laptop stability and clear sequential answers.
    opened.broker.setSetting(BUILD_CREW_SETTING, JSON.stringify({ maxAgents: 1, levels: {} }));
  } finally {
    opened.broker.close();
    opened.project.close();
    opened.telemetry.close();
  }
}

function findGitProjectDir(workspaceDir: string): string | null {
  if (fs.existsSync(path.join(workspaceDir, ".git"))) return workspaceDir;
  if (!fs.existsSync(workspaceDir)) return null;
  for (const name of fs.readdirSync(workspaceDir)) {
    const full = path.join(workspaceDir, name);
    if (fs.existsSync(path.join(full, ".git"))) return full;
  }
  return null;
}

function parseFlags(argv: readonly string[]): { readonly cmd: string; readonly flags: Record<string, string | string[] | boolean> } {
  const cmd = argv[0] ?? "help";
  const flags: Record<string, string | string[] | boolean> = {};
  for (let i = 1; i < argv.length; i += 1) {
    const token = argv[i]!;
    if (!token.startsWith("--")) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) {
      flags[key] = true;
    } else {
      i += 1;
      const prev = flags[key];
      if (prev === undefined) flags[key] = next;
      else if (Array.isArray(prev)) prev.push(next);
      else flags[key] = [String(prev), next];
    }
  }
  return { cmd, flags };
}

function strFlag(flags: Record<string, string | string[] | boolean>, key: string, fallback?: string): string {
  const v = flags[key];
  if (typeof v === "string") return v;
  if (Array.isArray(v) && v.length > 0) return v[0]!;
  if (fallback !== undefined) return fallback;
  throw new Error(`Missing required flag --${key}`);
}

function arrFlag(flags: Record<string, string | string[] | boolean>, key: string): string[] {
  const v = flags[key];
  if (typeof v === "string") return [v];
  if (Array.isArray(v)) return v;
  return [];
}

function readSession(runDir: string): SessionInfo {
  const sessionPath = path.join(path.resolve(runDir), "session.json");
  if (!fs.existsSync(sessionPath)) {
    throw new Error(`No session.json found at ${sessionPath}. Start the host first.`);
  }
  return JSON.parse(fs.readFileSync(sessionPath, "utf8")) as SessionInfo;
}

async function httpJson(url: string, init?: RequestInit): Promise<unknown> {
  const res = await fetch(url, init);
  const text = await res.text();
  const parsed = text.length > 0 ? (JSON.parse(text) as unknown) : null;
  if (!res.ok) {
    throw new Error(`HTTP ${String(res.status)} from ${url}: ${text}`);
  }
  return parsed;
}

async function runHost(flags: Record<string, string | string[] | boolean>): Promise<void> {
  const { RpcChannel } = await import("../../packages/test-kit/src/daemon.js");
  const { createHarnessDaemon } = await import("../../apps/daemon/dist/bootstrap/daemon-server.js");
  const { readSessionToken } = await import("../../apps/daemon/dist/bootstrap/session-token.js");
  const { GATEWAY_ROLES } = await import("../../apps/daemon/dist/models/model-gateway.js");
  const { startRealModelRelay } = await import("./relay.js");
  const runDir = path.resolve(strFlag(flags, "dir", "tools/real-model/runs/default"));
  const title = strFlag(flags, "title", "Real Model App");
  const relayPort = Number(strFlag(flags, "port", "0"));
  const openExisting = flags["open-existing"] === true;
  const mode = strFlag(flags, "mode", "host") === "custom" ? "custom" : "host";

  const profileDir = path.join(runDir, "profile");
  const workspaceDir = path.join(runDir, "workspace");
  fs.mkdirSync(profileDir, { recursive: true });
  fs.mkdirSync(workspaceDir, { recursive: true });

  const pipeId = `ef-realmodel-${crypto.randomBytes(4).toString("hex")}`;
  const pipePath = process.platform === "win32" ? `\\\\.\\pipe\\${pipeId}` : path.join(runDir, `${pipeId}.sock`);

  // Strictly isolate profile and pipe via env vars too.
  process.env.EF_HARNESS_PROFILE = profileDir;
  process.env.EF_HARNESS_PIPE = pipePath;
  // Limit planning parallelism to 1 for sequential answering and 16 GB laptop safety.
  if (!process.env.EF_HARNESS_LIMITS_JSON) {
    process.env.EF_HARNESS_LIMITS_JSON = JSON.stringify({
      planningParallelism: { hardwareSlots: 1, providerSlots: 1, developerMax: 1 },
    });
  }

  const eventsLogPath = path.join(runDir, "events.jsonl");
  const actionsLogPath = path.join(runDir, "actions.jsonl");
  const sessionPath = path.join(runDir, "session.json");

  const relay: RealModelRelayHandle = await startRealModelRelay({
    runDir,
    port: relayPort,
    onLog: (line) => console.log(line),
  });

  // Ensure the daemon never falls back to a public endpoint.
  process.env.EF_HARNESS_CHAT_BASE_URL = relay.baseUrl;
  console.log(`[run] configuring profile (mode=${mode})...`);
  await configureProfileForRelay(profileDir, relay.baseUrl, mode);
  console.log("[run] starting daemon...");

  const daemon = createHarnessDaemon({
    profileDir,
    pipePath,
    daemonVersion: "0.0.0-real-model",
    idleMs: 24 * 60 * 60 * 1000,
    initialIdleMs: 24 * 60 * 60 * 1000,
    handshakeMs: 10_000,
    simTask: false,
    simStepMs: 0,
    diffNote: "unused",
    largeDiffBytes: 0,
    probeOnStartup: false,
    defaultProjectsRoot: workspaceDir,
    // Force EF's native worker-loop (never invoke any external coding CLI).
    openCodeBinaryPath: "no-such-opencode-binary",
  });

  await daemon.start();
  console.log("[run] connecting to pipe...");
  const channel = await RpcChannel.connect(pipePath);
  const call = (method: string, params: Record<string, unknown> = {}, opId?: string) =>
    channel.request(method, params, opId);

  await call("session.hello", {
    token: readSessionToken(path.join(profileDir, "session.token")),
    protocol: "1.1",
    client: { name: "real-model-runner", version: "0.1" },
  });

  const recentEvents: Array<{ readonly ts: string; readonly type: string; readonly payload: unknown }> = [];
  channel.onNotification((method, params) => {
    if (method === "host.request") {
      const { requestId, params: payload } = params as { requestId: string; params: Record<string, unknown> };
      void (async () => {
        try {
          const res = await fetch(`${relay.baseUrl}/host/generate`, {
            method: "POST",
            headers: { "content-type": "application/json", accept: "text/event-stream" },
            body: JSON.stringify(payload),
          });
          const text = await res.text();
          const dataLine = text
            .split(/\r?\n/)
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trim())
            .at(-1);
          if (!dataLine) throw new Error("relay closed without sending a host response");
          const parsed = JSON.parse(dataLine) as { ok?: boolean; result?: unknown; error?: unknown };
          await call("host.respond", { requestId, ...parsed });
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          await call("host.respond", { requestId, ok: false, error: { message: msg } }).catch(() => undefined);
        }
      })();
      return;
    }
    if (method !== "events.batch") return;
    const batch = (params as { events?: Array<{ type: string; payload: unknown }> }).events ?? [];
    for (const ev of batch) {
      const record = { ts: new Date().toISOString(), type: ev.type, payload: ev.payload };
      recentEvents.push(record);
      if (recentEvents.length > 200) recentEvents.shift();
      fs.appendFileSync(eventsLogPath, `${JSON.stringify(record)}\n`, "utf8");
      if (
        ev.type.startsWith("build.") ||
        ev.type.startsWith("pipeline.") ||
        ev.type.startsWith("discovery.") ||
        ev.type === "error"
      ) {
        const preview = JSON.stringify(ev.payload).slice(0, 220);
        console.log(`[event] ${ev.type} ${preview}`);
      }
    }
  });
  await call("events.subscribe", { since_seq: 0 });
  if (mode === "host") {
    await call("host.register", { capabilities: ["models"], kind: "opencode" });
    await call("models.roles.set", {
      roles: Object.fromEntries(GATEWAY_ROLES.map((role: string) => [role, "opencode:real/model"])),
    });
  }

  const existingGit = openExisting ? findGitProjectDir(workspaceDir) : null;
  if (existingGit) {
    await call("project.open", { workspaceDir: existingGit });
    console.log(`[run] opened existing project at ${existingGit}`);
  } else {
    await call("project.create", { workspaceDir, title });
    console.log(`[run] created project "${title}" in ${workspaceDir}`);
  }

  const actions: ActionRecord[] = [];
  let shuttingDown = false;

  const shutdown = async (): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log("[run] shutting down cleanly...");
    await call("build.stop", {}, `stop-${String(Date.now())}`).catch(() => undefined);
    await daemon.shutdown("real-model-stop").catch(() => undefined);
    await channel.end().catch(() => undefined);
    await relay.close().catch(() => undefined);
    await new Promise<void>((resolve) => controlServer.close(() => resolve()));
    console.log("[run] stopped.");
  };

  const controlServer = http.createServer((req, res) => {
    void (async () => {
      const method = req.method ?? "GET";
      const pathname = (req.url ?? "/").split("?")[0] ?? "/";

      const sendJson = (status: number, body: unknown): void => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };

      if (method === "GET" && pathname === "/status") {
        const snap = (await call("snapshot.get")) as { sections?: Record<string, unknown> };
        const plan = (await call("plan.get", { noWait: true }).catch(() => null)) as unknown;
        sendJson(200, {
          relay: {
            url: relay.baseUrl,
            stats: relay.stats(),
            pending: relay.pending(),
          },
          projectDir: findGitProjectDir(workspaceDir) ?? workspaceDir,
          actions: actions.slice(-10),
          snapshot: snap.sections ?? snap,
          plan,
          recentEvents: recentEvents.slice(-25),
        });
        return;
      }

      if (method === "POST" && pathname === "/stop") {
        sendJson(200, { stopping: true });
        setTimeout(() => {
          void shutdown().then(() => process.exit(0));
        }, 50);
        return;
      }

      if (method === "POST" && pathname === "/action") {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string));
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
          method: string;
          params?: Record<string, unknown>;
          sync?: boolean;
          opId?: string;
        };
        const rec: ActionRecord = {
          id: `act-${String(actions.length + 1)}`,
          method: body.method,
          params: body.params ?? {},
          startedAt: new Date().toISOString(),
          status: "running",
        };
        actions.push(rec);
        const promise = call(body.method, body.params ?? {}, body.opId)
          .then((result) => {
            rec.status = "done";
            rec.finishedAt = new Date().toISOString();
            rec.result = result;
            fs.appendFileSync(actionsLogPath, `${JSON.stringify(rec)}\n`, "utf8");
          })
          .catch((error: unknown) => {
            rec.status = "error";
            rec.finishedAt = new Date().toISOString();
            rec.error = error instanceof Error ? error.message : String(error);
            fs.appendFileSync(actionsLogPath, `${JSON.stringify(rec)}\n`, "utf8");
          });

        if (body.sync) {
          await promise;
          sendJson(200, rec);
          return;
        }
        // Wait briefly: if the call finishes fast (no model turn needed), return the finished result;
        // if a model request is pending, return immediately so the caller can answer it.
        await Promise.race([
          promise,
          new Promise<void>((resolve) => {
            const deadline = Date.now() + 1500;
            const t = setInterval(() => {
              if (relay.pending().length > 0 || Date.now() >= deadline) {
                clearInterval(t);
                resolve();
              }
            }, 100);
          }),
        ]);
        sendJson(200, { action: rec, pendingRelay: relay.pending() });
        return;
      }

      sendJson(404, { error: "not found" });
    })().catch((error: unknown) => {
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
    });
  });

  await new Promise<void>((resolve, reject) => {
    controlServer.once("error", reject);
    controlServer.listen(0, "127.0.0.1", () => {
      controlServer.off("error", reject);
      resolve();
    });
  });

  const controlAddr = controlServer.address() as AddressInfo;
  const controlUrl = `http://127.0.0.1:${String(controlAddr.port)}`;
  const session: SessionInfo = {
    runDir,
    profileDir,
    workspaceDir,
    pipePath,
    relayUrl: relay.baseUrl,
    controlUrl,
    pid: process.pid,
    title,
  };
  fs.writeFileSync(sessionPath, JSON.stringify(session, null, 2), "utf8");

  console.log(`[run] READY`);
  console.log(`  runDir:     ${runDir}`);
  console.log(`  profileDir: ${profileDir}`);
  console.log(`  workspace:  ${workspaceDir}`);
  console.log(`  pipe:       ${pipePath}`);
  console.log(`  relayUrl:   ${relay.baseUrl}`);
  console.log(`  controlUrl: ${controlUrl}`);

  process.on("SIGINT", () => void shutdown().then(() => process.exit(0)));
  process.on("SIGTERM", () => void shutdown().then(() => process.exit(0)));
}

function printStatus(data: any): void {
  const relay = data.relay;
  const snap = data.snapshot ?? {};
  const project = snap.project ?? {};
  const discovery = snap.discovery ?? {};
  const plan = data.plan?.plan ?? {};
  const preview = data.plan?.planPreview ?? {};

  console.log("=== EF HARNESS REAL-MODEL STATUS ===");
  console.log(`Phase: ${String(project.phase ?? "unknown")} | ProjectId: ${String(project.projectId ?? "?")} | Dir: ${String(data.projectDir ?? "?")}`);
  console.log(
    `Relay: completed=${String(relay.stats.completed)} pending=${String(relay.stats.pending)} in=${String(relay.stats.inputTokens)} out=${String(relay.stats.outputTokens)}`,
  );

  if (Array.isArray(relay.pending) && relay.pending.length > 0) {
    console.log("\n--- PENDING MODEL REQUESTS ---");
    for (const p of relay.pending) {
      const waitSec = Math.round((Date.now() - p.startedAt) / 1000);
      console.log(`  #${p.id} [${p.stage}] wait=${waitSec}s est_in=${p.estInputTokens} tools=${p.toolCount}`);
      console.log(`    read:   ${p.requestMdPath}`);
      console.log(`    answer: ${p.answerJsonPath}`);
    }
  }

  const actions = Array.isArray(data.actions) ? data.actions : [];
  if (actions.length > 0) {
    console.log("\n--- RECENT USER ACTIONS ---");
    for (const act of actions.slice(-5)) {
      const summary =
        act.status === "error"
          ? `ERROR: ${act.error}`
          : act.status === "done"
            ? JSON.stringify(act.result).slice(0, 300)
            : "running...";
      console.log(`  ${act.id} ${act.method} [${act.status}]: ${summary}`);
    }
  }

  const card = discovery.currentCard;
  if (card && card.status === "open") {
    console.log(`\n--- OPEN DISCOVERY CARD (batchId=${card.batchId}) ---`);
    for (const q of card.questions ?? []) {
      console.log(`  Q [${q.status}] id=${q.questionId} v=${q.optionsVersion} criterion=${q.criterion ?? ""}`);
      console.log(`    ${q.text}`);
      for (const opt of q.options ?? []) {
        console.log(`      - ${opt.id}: ${opt.label}${opt.recommended ? " (recommended)" : ""}`);
      }
    }
  } else if (discovery.readiness) {
    console.log(`\nDiscovery readiness: settled=${String(discovery.readiness?.known?.settledTotal ?? 0)}`);
  }

  if (plan.status) {
    console.log(
      `\nPlan: status=${String(plan.status)} previewAvailable=${String(preview.available ?? false)} tasks=${String(plan.tasks?.length ?? 0)}${plan.error ? ` error=${String(plan.error)}` : ""}`,
    );
  }

  const recentEvents = Array.isArray(data.recentEvents) ? data.recentEvents : [];
  if (recentEvents.length > 0) {
    console.log("\n--- RECENT EVENTS (last 10) ---");
    for (const ev of recentEvents.slice(-10)) {
      console.log(`  ${ev.ts.slice(11, 19)} ${ev.type} ${JSON.stringify(ev.payload).slice(0, 200)}`);
    }
  }
}

async function main(): Promise<void> {
  const { cmd, flags } = parseFlags(process.argv.slice(2));
  if (cmd === "start") {
    await runHost(flags);
    return;
  }

  const runDir = strFlag(flags, "dir", "tools/real-model/runs/default");
  const session = readSession(runDir);

  if (cmd === "status") {
    const data = await httpJson(`${session.controlUrl}/status`);
    if (flags.json === true) console.log(JSON.stringify(data, null, 2));
    else printStatus(data);
    return;
  }

  if (cmd === "stop") {
    const data = await httpJson(`${session.controlUrl}/stop`, { method: "POST" });
    console.log(JSON.stringify(data));
    return;
  }

  if (cmd === "send") {
    const text = strFlag(flags, "text");
    const data = await httpJson(`${session.controlUrl}/action`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ method: "chat.send", params: { text }, sync: flags.sync === true }),
    });
    console.log(JSON.stringify(data, null, 2));
    return;
  }

  if (cmd === "answer") {
    const questionId = strFlag(flags, "question");
    const statusData = (await httpJson(`${session.controlUrl}/status`)) as any;
    const card = statusData.snapshot?.discovery?.currentCard;
    const question = card?.questions?.find((q: any) => q.questionId === questionId);
    const optionsVersion =
      flags.version !== undefined ? Number(strFlag(flags, "version")) : Number(question?.optionsVersion ?? 1);
    const selectedOptionIds = arrFlag(flags, "option");
    const freeText = typeof flags.text === "string" ? flags.text : undefined;
    const params: Record<string, unknown> = {
      questionId,
      optionsVersion,
      ...(selectedOptionIds.length > 0 ? { selectedOptionIds } : {}),
      ...(freeText !== undefined ? { freeText } : {}),
    };
    const data = await httpJson(`${session.controlUrl}/action`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ method: "discovery.answer", params, sync: flags.sync === true }),
    });
    console.log(JSON.stringify(data, null, 2));
    return;
  }

  if (cmd === "accept-recommended") {
    const statusData = (await httpJson(`${session.controlUrl}/status`)) as any;
    const batchId =
      typeof flags.batch === "string" ? flags.batch : statusData.snapshot?.discovery?.currentCard?.batchId;
    if (!batchId) throw new Error("No open batchId found");
    const data = await httpJson(`${session.controlUrl}/action`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        method: "discovery.acceptRecommended",
        params: { batchId, scope: "batch", includeMustAsk: true },
        sync: flags.sync === true,
      }),
    });
    console.log(JSON.stringify(data, null, 2));
    return;
  }

  if (cmd === "plan") {
    const data = await httpJson(`${session.controlUrl}/action`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ method: "plan.get", params: { noWait: true }, sync: true }),
    });
    console.log(JSON.stringify(data, null, 2));
    return;
  }

  if (cmd === "start-build") {
    const approve = await httpJson(`${session.controlUrl}/action`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        method: "plan.approveStart",
        params: { explicitStartBuildClick: true },
        sync: true,
      }),
    });
    const started = await httpJson(`${session.controlUrl}/action`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        method: "build.start",
        // The same words the Start button sends: packages may be installed.
        params: { wait: false, crew: "install allow-internet" },
        opId: `build-${String(Date.now())}`,
        sync: true,
      }),
    });
    console.log(JSON.stringify({ approve, started }, null, 2));
    return;
  }

  if (cmd === "rpc") {
    const method = strFlag(flags, "method");
    const paramsRaw = strFlag(flags, "params", "{}");
    const params = JSON.parse(paramsRaw) as Record<string, unknown>;
    const data = await httpJson(`${session.controlUrl}/action`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ method, params, opId: `rpc-${String(Date.now())}`, sync: flags.sync === true }),
    });
    console.log(JSON.stringify(data, null, 2));
    return;
  }

  console.log("Usage: run.ts <start|status|send|answer|accept-recommended|plan|start-build|rpc|stop> --dir <runDir> ...");
}

void main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.stack ?? err.message : String(err));
  process.exit(1);
});
