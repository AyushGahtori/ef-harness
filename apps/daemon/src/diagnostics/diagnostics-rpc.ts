// The Diagnostics screen's backend: real self-checks, the daemon log, and a bundle that is actually written to disk.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { vault } from "@ef-harness/governor";
import { SecretRedactor, type StreamingRedactor } from "@ef-harness/shared-contracts";
import { redactChatText } from "../chat/send-chat.js";
import { RedactedDiagnosticsBundleExporter } from "./bundle-exporter.js";
import { findTool } from "../execution/required-tools.js";
import { DiagnosticsSelfCheck, type SelfCheckProbes } from "./self-check.js";
import { DAEMON_LOG_LINE_CAP, type BundlePreview, type SelfCheckStatus } from "./types.js";

export interface DiagnosticsContext {
  readonly profileDir: string;
  readonly logFile: string;
  readonly stateDbPath: string;
  readonly globalDbPath: string;
  readonly telemetryPath: string;
  /** Passed in: nothing under diagnostics/ may hold network code. */
  readonly pipeRoundTrip: () => Promise<number | null>;
  readonly appVersion: string;
  /** The daemon's own access token; never leaves in a log line. */
  readonly token: string;
}

export interface CheckRow {
  readonly id: string;
  readonly name: string;
  readonly status: "pass" | "warn" | "fail";
  readonly detail: string;
  readonly fix: readonly string[];
}

export interface LogRow {
  readonly at: number | null;
  readonly level: "info" | "warn" | "error";
  readonly text: string;
}

const NAMES: Readonly<Record<string, { name: string; fix: string }>> = {
  "sqlite-quick-check": { name: "Databases", fix: "Restore the damaged database from a backup, then run the check again." },
  "named-pipe-rtt": { name: "Connection to EF", fix: "Close extra EF windows and restart EF." },
  "mingit-version": { name: "Git", fix: "Install Git from https://git-scm.com/download/win, then restart EF." },
  "package-managers": { name: "npm and pnpm", fix: "Install Node.js from https://nodejs.org, run `npm install -g pnpm`, then restart EF." },
  "dpapi-vault-unlock": { name: "Saved key storage", fix: "Sign in to Windows again, then restart EF." },
  "disk-headroom": { name: "Free disk space", fix: "Free some space on the drive." },
  "active-port-leases": { name: "Preview ports", fix: "Restart EF to release the stuck ports." },
};

const PASS: Readonly<Record<SelfCheckStatus, CheckRow["status"]>> = { green: "pass", amber: "warn", red: "fail" };

export async function selfCheck(
  ctx: DiagnosticsContext,
  probes: Partial<SelfCheckProbes> = {},
): Promise<{ readonly startedAt: number; readonly checkedAt: number; readonly checks: readonly CheckRow[] }> {
  const report = await new DiagnosticsSelfCheck(
    {
      stateDbPath: ctx.stateDbPath,
      globalDbPath: ctx.globalDbPath,
      telemetryPath: ctx.telemetryPath,
      namedPipe: probes.namedPipe ?? { roundTripMs: ctx.pipeRoundTrip },
      minGit: probes.minGit ?? { version: gitVersion },
      dpapi: probes.dpapi ?? { unlock: () => vaultUnlock(ctx.profileDir) },
      disk: probes.disk ?? { freeBytes: () => freeBytes(ctx.profileDir) },
      leases: probes.leases ?? { leases: () => portLeases(ctx.globalDbPath) },
      packageManagers: probes.packageManagers ?? { find: () => ({ npm: findTool("npm") !== null, pnpm: findTool("pnpm") !== null }) },
    },
    { probeTimeoutMs: 5_000, budgetMs: 6_000 },
  ).run();
  return {
    startedAt: Date.now() - Math.round(process.uptime() * 1000),
    checkedAt: Date.now(),
    checks: report.items.map((item) => ({
      id: item.id,
      name: NAMES[item.id]?.name ?? item.name,
      status: PASS[item.status],
      detail: item.detail,
      fix: item.status === "green" ? [] : [NAMES[item.id]?.fix ?? "Run the check again after restarting EF."],
    })),
  };
}

export function logTail(
  ctx: DiagnosticsContext,
  params: Record<string, unknown>,
): { readonly file: string; readonly lines: readonly LogRow[]; readonly matched: number } {
  const level = params.level === "warn" || params.level === "error" ? params.level : "info";
  const search = typeof params.search === "string" ? params.search.trim().toLowerCase() : "";
  const limit = Math.max(1, Math.min(500, typeof params.limit === "number" ? Math.floor(params.limit) : 200));
  const rows = readTail(ctx.logFile)
    .map((line) => logRow(line, ctx.token))
    .filter((row) => level === "info" || row.level === "error" || row.level === level)
    .filter((row) => !search || row.text.toLowerCase().includes(search));
  return { file: ctx.logFile, lines: rows.slice(-limit), matched: rows.length };
}

/** The last support file shown, per profile: what is saved is exactly what was seen. */
const shown = new Map<string, { readonly id: string; readonly preview: BundlePreview }>();

export interface SavedBundle {
  readonly path: string;
  readonly files: readonly { name: string; byteLength: number }[];
  readonly secretCount: number;
}

export interface ShownBundle {
  readonly previewId: string;
  readonly files: readonly { name: string; byteLength: number; text: string }[];
  readonly secretCount: number;
}

/**
 * `{preview: true}` shows what the support file would hold and writes nothing. `{previewId}` saves that. Without either,
 * it is built and saved at once.
 */
export async function saveBundle(
  ctx: DiagnosticsContext,
  params: Record<string, unknown>,
  probes: Partial<SelfCheckProbes> = {},
): Promise<SavedBundle | ShownBundle> {
  const exporter = new RedactedDiagnosticsBundleExporter();
  if (typeof params.previewId === "string") {
    const last = shown.get(ctx.profileDir);
    if (!last || last.id !== params.previewId) throw new Error("That preview is gone. Look at the support file again, then save it.");
    return write(ctx, exporter, last.preview);
  }
  const preview = await buildBundle(ctx, params, exporter, probes);
  if (params.preview !== true) return write(ctx, exporter, preview);
  const previewId = randomUUID();
  shown.set(ctx.profileDir, { id: previewId, preview });
  return {
    previewId,
    files: preview.files.map((file) => ({ name: file.name, byteLength: file.bytes.byteLength, text: file.text.slice(-20_000) })),
    secretCount: 0,
  };
}

function write(ctx: DiagnosticsContext, exporter: RedactedDiagnosticsBundleExporter, preview: BundlePreview): SavedBundle {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const destination = path.join(ctx.profileDir, "diagnostics", `ef-diagnostics-${stamp}.zip`);
  exporter.saveZip(preview, destination);
  return { path: destination, files: preview.files.map((file) => ({ name: file.name, byteLength: file.bytes.byteLength })), secretCount: 0 };
}

async function buildBundle(
  ctx: DiagnosticsContext,
  params: Record<string, unknown>,
  exporter: RedactedDiagnosticsBundleExporter,
  probes: Partial<SelfCheckProbes>,
): Promise<BundlePreview> {
  const health = await selfCheck(ctx, probes);
  const canary = typeof params.canary === "string" ? params.canary : "";
  const secrets = new SecretRedactor();
  if (ctx.token) secrets.register("SECRET", ctx.token);
  if (canary) secrets.register("SECRET", canary);
  const lines = readTail(ctx.logFile).map((line) => redactChatText(line));
  if (typeof params.logLine === "string") lines.push(params.logLine);
  const preview = exporter.createPreview({
    osVersion: `${os.type()} ${os.release()}`,
    ramClass: `${String(Math.round(os.totalmem() / 1024 ** 3))} GB`,
    cpuClass: `${String(os.cpus().length)} threads`,
    appVersion: ctx.appVersion,
    componentVersions: { node: process.versions.node },
    metrics24h: {},
    governorTimeline: [],
    daemonLogLines: lines,
    schemaHealth: {},
    selfCheck: health.checks.map((check) => ({ ...check, detail: redactChatText(check.detail) })),
    includeSanitizedGraph: false,
    graphNodes: [],
    redactor: {
      registerCanary: (secret) => secrets.register("SECRET", secret),
      redact: (text) => {
        const stream: StreamingRedactor = secrets.openStream();
        return stream.push(text) + stream.flush();
      },
    },
    windowsUsernames: [os.userInfo().username],
    repoFolderNames: [],
    hostnames: [os.hostname()],
    canaries: canary ? [canary] : [],
  });
  let secretCount = 0;
  for (const file of preview.files) {
    secretCount += secrets.scanForSecrets(file.text).length;
    if (canary && file.text.includes(canary)) secretCount += 1;
  }
  // A bundle that still holds a secret is never shown or written.
  if (secretCount > 0) throw new Error("The bundle still held a secret after cleaning, so it was not saved.");
  return preview;
}

/** The end of the log only: the file grows for as long as EF is installed. */
function readTail(file: string, maxBytes = 512 * 1024): readonly string[] {
  if (!fs.existsSync(file)) return [];
  const size = fs.statSync(file).size;
  const start = Math.max(0, size - maxBytes);
  const buffer = Buffer.alloc(size - start);
  const handle = fs.openSync(file, "r");
  try {
    fs.readSync(handle, buffer, 0, buffer.length, start);
  } finally {
    fs.closeSync(handle);
  }
  const lines = buffer.toString("utf8").split("\n").filter((line) => line.trim().length > 0);
  if (start > 0) lines.shift();
  return lines.slice(-DAEMON_LOG_LINE_CAP);
}

function logRow(line: string, token: string): LogRow {
  const clean = redactChatText(token ? line.replaceAll(token, "[redacted]") : line);
  try {
    const record = JSON.parse(clean) as Record<string, unknown>;
    const { ts, level, msg, ...rest } = record;
    const extra = Object.entries(rest)
      .filter(([key]) => key !== "pid")
      .map(([key, value]) => `${key}=${typeof value === "string" ? value : JSON.stringify(value)}`)
      .join(" ");
    return {
      at: typeof ts === "number" ? ts : null,
      level: level === "error" || level === "fatal" ? "error" : level === "warn" ? "warn" : "info",
      text: [typeof msg === "string" ? msg : "", extra].filter(Boolean).join(" ").slice(0, 600),
    };
  } catch {
    return { at: null, level: "info", text: clean.slice(0, 600) };
  }
}

function gitVersion(): Promise<string | null> {
  return new Promise((resolve) => {
    execFile("git", ["--version"], { windowsHide: true, timeout: 4_000 }, (error, stdout) => {
      resolve(error ? null : stdout.trim().replace(/^git version /, ""));
    });
  });
}

async function vaultUnlock(profileDir: string): Promise<{ ok: boolean; detail: string }> {
  try {
    await vault.sharedDpapiMaterialStore(path.join(profileDir, "vault")).warm();
    return { ok: true, detail: "Windows can unlock saved keys." };
  } catch (error) {
    return { ok: false, detail: error instanceof Error ? error.message : "Windows could not unlock saved keys." };
  }
}

function freeBytes(dir: string): { drive: string; freeBytes: number } {
  const stats = fs.statfsSync(dir);
  return { drive: path.parse(path.resolve(dir)).root, freeBytes: stats.bavail * stats.bsize };
}

function portLeases(globalDbPath: string): { port: number; owner: string; stuck: boolean }[] {
  const database = new DatabaseSync(globalDbPath, { readOnly: true });
  try {
    const rows = database.prepare("SELECT port, project, environment, expires_at FROM port_leases").all();
    return rows.map((row) => ({
      port: Number(row.port),
      owner: `${String(row.project)}/${String(row.environment)}`,
      stuck: typeof row.expires_at === "number" && row.expires_at <= Date.now(),
    }));
  } finally {
    database.close();
  }
}
