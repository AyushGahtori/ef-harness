import * as childProcess from "node:child_process";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import type { StaleOwnerReason, WriterOwner } from "./types.js";

export interface ProcessIdentity {
  pid: number;
  processStartTime: string;
  hostname: string;
}

export type OwnerClassification =
  | { kind: "none" }
  | { kind: "self" }
  | { kind: "live-other" }
  | { kind: "dead"; reason: StaleOwnerReason }
  | { kind: "reused"; reason: StaleOwnerReason };

let cachedIdentity: ProcessIdentity | undefined;

type StartTimeReader = (pid: number) => string | null;
let startTimeReaderForTests: StartTimeReader | undefined;

/**
 * Test seam (no production caller). Replaces the OS query (PowerShell on Windows, ps or /proc on POSIX) so fast tests
 * never start a process. Pass undefined to restore the real query.
 */
export function setProcessStartTimeReaderForTests(reader: StartTimeReader | undefined): void {
  startTimeReaderForTests = reader;
  shared[OWN_QUERY] = undefined;
}

/**
 * This process's own start-time query, shared by every caller on this thread. A query that got no answer is not kept.
 * Held on globalThis: the bundle's small entry and the code it loads each carry a copy of this module.
 */
const OWN_QUERY = Symbol.for("ef-harness.own-start-time-query");
const shared = globalThis as { [OWN_QUERY]?: Promise<string | null> | undefined };

/**
 * This process's own OS start time, asked once and without blocking. Null when the OS cannot answer; the next call asks
 * again, and currentProcessIdentity keeps its synchronous query and `local:` fallback.
 */
export function resolveOwnProcessStartTime(): Promise<string | null> {
  const running = shared[OWN_QUERY];
  if (running) return running;
  const query: Promise<string | null> = queryStartTimeAsync(process.pid)
    .catch(() => null)
    .then((value) => {
      if (value === null && shared[OWN_QUERY] === query) shared[OWN_QUERY] = undefined;
      return value;
    });
  shared[OWN_QUERY] = query;
  return query;
}

/** The pid and start time of one process, as one thread hands them to another. */
export interface ProcessIdentitySeed {
  readonly pid: number;
  readonly processStartTime: string;
}

/**
 * Gives this thread the identity another part of this process already asked the OS for, so it does not ask again.
 * Refuses (returns false) another pid, an empty or unverified token, the `local:` fallback, and a value that differs
 * from one this thread already uses: an identity never changes once it may have been written to an owner row.
 */
export function seedProcessIdentity(seed: ProcessIdentitySeed): boolean {
  const { pid, processStartTime } = seed;
  if (pid !== process.pid || typeof processStartTime !== "string" || processStartTime.trim().length === 0) return false;
  if (isUnverifiedStartToken(processStartTime) || processStartTime.startsWith("local:")) return false;
  if (cachedIdentity) return cachedIdentity.processStartTime === processStartTime;
  cachedIdentity = { pid, processStartTime, hostname: os.hostname() };
  return true;
}

/** Test seam (no production caller): forgets the cached identity and the shared query, as a new process would. */
export function resetProcessIdentityForTests(): void {
  cachedIdentity = undefined;
  shared[OWN_QUERY] = undefined;
}

export function currentProcessIdentity(): ProcessIdentity {
  if (!cachedIdentity) {
    const startTime = queryStartTime(process.pid) ?? `local:${process.pid}:${randomUUID()}`;
    cachedIdentity = {
      pid: process.pid,
      processStartTime: startTime,
      hostname: os.hostname(),
    };
  }
  return cachedIdentity;
}

/**
 * A live PID is not enough: Windows reuses PIDs. The creation timestamp must match too.
 */
export function classifyOwner(previous: WriterOwner | null): OwnerClassification {
  if (!previous) return { kind: "none" };
  if (!Number.isInteger(previous.pid) || previous.pid <= 0) {
    return { kind: "dead", reason: "pid_dead" };
  }
  // A pid that no longer exists is dead whatever its start time was, so nothing is asked of the OS for it.
  if (previous.pid !== process.pid && !pidExists(previous.pid)) {
    return { kind: "dead", reason: "pid_dead" };
  }
  const current = currentProcessIdentity();
  if (previous.pid === current.pid && previous.processStartTime === current.processStartTime) {
    return { kind: "self" };
  }
  const observed = previous.pid === current.pid ? current.processStartTime : queryStartTime(previous.pid);
  if (observed === null) {
    return { kind: "live-other" };
  }
  if (observed === previous.processStartTime) {
    return previous.pid === current.pid ? { kind: "self" } : { kind: "live-other" };
  }
  return { kind: "reused", reason: "pid_reused" };
}

export function pidExists(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errorCode(error) === "EPERM";
  }
}

export function queryStartTime(pid: number): string | null {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  if (cachedIdentity && pid === cachedIdentity.pid) return cachedIdentity.processStartTime;
  if (startTimeReaderForTests) return startTimeReaderForTests(pid);
  if (process.platform === "win32") return queryWindowsStartTime(pid);
  return queryPosixStartTime(pid);
}

/** Runs a Windows helper and returns its stdout; throws when it cannot run or exits non-zero. */
export type WindowsCommandRunner = (file: string, args: readonly string[]) => string;

const defaultWindowsCommandRunner: WindowsCommandRunner = (file, args) =>
  execFileSync(file, [...args], { encoding: "utf8", windowsHide: true, timeout: 15_000 });

let windowsCommandRunnerForTests: WindowsCommandRunner | undefined;

/**
 * Test seam (no production caller). Replaces the Windows command runner so fast tests never start cscript or
 * PowerShell. Pass undefined to restore the real runner.
 */
export function setWindowsCommandRunnerForTests(runner: WindowsCommandRunner | undefined): void {
  windowsCommandRunnerForTests = runner;
  shared[OWN_QUERY] = undefined;
}

/**
 * Windows start time as epoch milliseconds, the same value the PowerShell `Get-Process` query returns. The primary
 * source is WMI `Win32_Process.CreationDate` read through cscript (about 0.3 s here, against 3 to 4 s for
 * powershell.exe on the same loaded box). WMI's CreationDate and Get-Process StartTime come from the same kernel
 * creation time, so the converted value is identical and persisted owner rows keep matching. PowerShell is the
 * fallback when WMI cannot answer.
 */
function queryWindowsStartTime(pid: number): string | null {
  return queryWindowsStartTimeWith(pid, windowsCommandRunnerForTests ?? defaultWindowsCommandRunner);
}

export function queryWindowsStartTimeWith(pid: number, run: WindowsCommandRunner): string | null {
  try {
    const fromWmi = queryWmiStartTime(pid, run);
    if (fromWmi !== null) return fromWmi;
  } catch {
    // cscript or WMI could not answer; the PowerShell query below yields the same value.
  }
  return queryPowerShellStartTime(pid, run);
}

const WMI_CREATION_DATE_RE = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})\.(\d{3})\d{3}([+-]\d{3})$/;

/**
 * Converts a WMI CreationDate (`yyyymmddHHMMSS.mmmmmm+UUU`: local wall-clock time, then the UTC offset in minutes)
 * to the epoch-millisecond string that PowerShell's `DateTimeOffset.ToUnixTimeMilliseconds()` returns.
 */
export function wmiCreationDateToEpochMs(value: string): string | null {
  const match = WMI_CREATION_DATE_RE.exec(value.trim());
  if (!match) return null;
  // The regex guarantees every group is digits (with an optional sign on the offset), so Number() is exact here.
  const field = (index: number): number => Number(match[index]);
  const wallClockAsUtc = Date.UTC(field(1), field(2) - 1, field(3), field(4), field(5), field(6)) + field(7);
  return String(wallClockAsUtc - field(8) * 60_000);
}

const WMI_PROBE_LINES = [
  "Set args = WScript.Arguments",
  'Set svc = GetObject("winmgmts:")',
  'Set procs = svc.ExecQuery("SELECT CreationDate FROM Win32_Process WHERE ProcessId = " & args(0))',
  "For Each p In procs",
  "  WScript.Echo p.CreationDate",
  "Next",
];

/** Writes the WMI probe once under a content-hashed name in the temp dir and returns its path. */
function wmiProbePath(): string {
  const body = WMI_PROBE_LINES.join("\r\n") + "\r\n";
  const digest = createHash("sha256").update(body).digest("hex").slice(0, 16);
  const probePath = path.join(os.tmpdir(), `ef-harness-wmi-creation-date-${digest}.vbs`);
  if (!fs.existsSync(probePath)) fs.writeFileSync(probePath, body, "utf8");
  return probePath;
}

/** First non-empty line of the WMI probe output, converted; null when WMI returned no row. */
function wmiStartTimeFromOutput(stdout: string): string | null {
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    return wmiCreationDateToEpochMs(trimmed);
  }
  return null;
}

/** The PowerShell query prints the epoch-ms integer on success. */
function powerShellStartTimeFromOutput(stdout: string): string | null {
  const value = stdout.trim();
  return /^-?\d+$/.test(value) ? value : null;
}

// pid is an integer checked by queryStartTime, so it is safe to pass as an argument.
function wmiArgs(pid: number): readonly string[] {
  return ["//NoLogo", wmiProbePath(), String(pid)];
}

function powerShellArgs(pid: number): readonly string[] {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    `try { $process = Get-Process -Id ${pid} -ErrorAction Stop; Write-Output ([DateTimeOffset]::new($process.StartTime.ToUniversalTime()).ToUnixTimeMilliseconds()) } catch { exit 3 }`,
  ].join("; ");
  return ["-NoProfile", "-NonInteractive", "-Command", script];
}

function queryWmiStartTime(pid: number, run: WindowsCommandRunner): string | null {
  return wmiStartTimeFromOutput(run("cscript.exe", wmiArgs(pid)));
}

function queryPowerShellStartTime(pid: number, run: WindowsCommandRunner): string | null {
  try {
    return powerShellStartTimeFromOutput(run("powershell.exe", powerShellArgs(pid)));
  } catch {
    return null;
  }
}

const defaultAsyncWindowsRunner: AsyncWindowsCommandRunner = (file, args) =>
  new Promise<string>((resolve, reject) => {
    // Namespace access: the renderer bundle shims child_process with only execFileSync, and this path runs in the daemon.
    childProcess.execFile(file, [...args], { encoding: "utf8", windowsHide: true, timeout: 15_000 }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout);
    });
  });

/**
 * Same value as queryWindowsStartTimeWith, but never blocks the event loop. Used off the boot path, where a
 * synchronous 1 to 3 s query would stall the daemon.
 */
export async function queryWindowsStartTimeAsyncWith(
  pid: number,
  run: AsyncWindowsCommandRunner,
): Promise<string | null> {
  try {
    const fromWmi = wmiStartTimeFromOutput(await run("cscript.exe", wmiArgs(pid)));
    if (fromWmi !== null) return fromWmi;
  } catch {
    // cscript or WMI could not answer; PowerShell below yields the same value.
  }
  try {
    return powerShellStartTimeFromOutput(await run("powershell.exe", powerShellArgs(pid)));
  } catch {
    return null;
  }
}

export type AsyncWindowsCommandRunner = (file: string, args: readonly string[]) => Promise<string>;

/**
 * Asynchronous start-time query with the same value and seams as queryStartTime. Own-process identity is not read from
 * the cache here: the caller asks for the exact OS value.
 */
export async function queryStartTimeAsync(pid: number): Promise<string | null> {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  if (startTimeReaderForTests) return startTimeReaderForTests(pid);
  if (process.platform === "win32") {
    return queryWindowsStartTimeAsyncWith(pid, windowsAsyncRunnerForTests ?? defaultAsyncWindowsRunner);
  }
  return queryPosixStartTime(pid);
}

let windowsAsyncRunnerForTests: AsyncWindowsCommandRunner | undefined;

/** Test seam (no production caller) for the asynchronous Windows runner. Pass undefined to restore the real runner. */
export function setAsyncWindowsCommandRunnerForTests(runner: AsyncWindowsCommandRunner | undefined): void {
  windowsAsyncRunnerForTests = runner;
  shared[OWN_QUERY] = undefined;
}

/**
 * Start-time tokens that were written without an OS value: `pending:` (the lock is written before the exact query
 * finishes) and `uptime:` (written by older builds when the query failed). Neither can match an OS value, so a holder
 * with such a token is treated as held while its pid is alive. Failing closed here stops a second daemon from starting
 * while the first is still booting.
 */
export function isUnverifiedStartToken(token: string): boolean {
  return token.startsWith("pending:") || token.startsWith("uptime:");
}

function queryPosixStartTime(pid: number): string | null {
  const statPath = `/proc/${pid}/stat`;
  try {
    const stat = fs.readFileSync(statPath, "utf8");
    const close = stat.lastIndexOf(")");
    if (close < 0) return null;
    const fields = stat.slice(close + 2).split(" ");
    const startTicks = fields[19];
    return startTicks && /^\d+$/.test(startTicks) ? startTicks : null;
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
  }
  try {
    const stdout = execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 5_000,
    });
    const value = stdout.trim();
    return value.length > 0 ? value : null;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.length === 0) return null;
    return null;
  }
}

function errorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object" || !("code" in error)) return undefined;
  const code = error.code;
  return typeof code === "string" ? code : undefined;
}
