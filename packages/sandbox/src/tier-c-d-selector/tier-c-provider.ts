import fs from "node:fs";
import path from "node:path";
import { createTierCAttemptFolderAcl } from "../attempt-folder/acl-port.js";
import { inspectSealedAttempt, readAttemptMarker, removeTreeWithRetry } from "../attempt-folder/checkout.js";
import { AttemptFolderAclDriftError, AttemptFolderNotSealedError, AttemptRootForeignError } from "../attempt-folder/errors.js";
import { attemptRootHasSentinel, attemptSiblingPaths } from "../attempt-folder/layout.js";
import { NetworkPathRejectedError, TierCLaunchError, WrappedModeForbiddenOnTierCError } from "./errors.js";
import { buildTierCEnvironment, buildWindowsCommandLine, environmentBlockText } from "./environment.js";
import { assertSafeAbsolutePath, pathClassFromDrive } from "./paths.js";
import { sharedTierCBroker } from "./tier-c-broker.js";
import type { TierCBrokerApi } from "./tier-c-broker.js";
import type {
  CommandResult,
  CommandSpec,
  SandboxInstance,
  SandboxLaunchSpec,
  SandboxTierProvider,
  TierCapabilityFlags,
  TierProbeResult,
  WindowsJobManager,
  WrappedProcessHandle,
} from "./types.js";

export { createSyntheticCapabilitySid } from "./capability-sid.js";

export const TIER_C_CAPABILITIES: TierCapabilityFlags = Object.freeze({
  fileWritesEnforced: true,
  secretReadsDenied: false,
  networkEnforced: false,
  requiresAdmin: false,
  badge: "weaker_sandbox_yellow",
});

export interface TierCProviderOptions {
  readonly broker?: TierCBrokerApi;
  readonly jobManager?: WindowsJobManager;
  readonly driveType?: (target: string) => Promise<string>;
  readonly systemRoot?: string;
  readonly pathEntries?: readonly string[];
}

function executableDirectory(executable: string): string {
  return path.dirname(executable);
}

/**
 * Runs commands under a write-restricted token. The provider never prepares a folder itself: it only runs in a
 * folder that `checkoutAttemptFolder` sealed (prepared while empty, filled by the app, then marked). A folder it
 * was not handed as sealed is refused with a typed error, and nothing is stamped.
 */
export class TierCRestrictedTokenProvider implements SandboxTierProvider {
  readonly tier = "C" as const;
  readonly capabilities = TIER_C_CAPABILITIES;
  private readonly broker: TierCBrokerApi;
  /**
   * Warm instances still in flight, per temp folder. Commands on one worktree share one sealed temp, and a command's
   * dispose must not wipe the wrapper and capture files of a sibling that is still running.
   */
  private readonly inFlightByTemp = new Map<string, number>();
  private readonly jobManager: WindowsJobManager | undefined;
  private readonly driveType: ((target: string) => Promise<string>) | undefined;
  private readonly systemRoot: string;
  private readonly pathEntries: readonly string[] | undefined;

  constructor(options: TierCProviderOptions = {}) {
    this.broker = options.broker ?? sharedTierCBroker();
    this.jobManager = options.jobManager;
    this.driveType = options.driveType;
    this.systemRoot = options.systemRoot ?? process.env.SystemRoot ?? "C:\\Windows";
    this.pathEntries = options.pathEntries;
  }

  async probe(): Promise<TierProbeResult> {
    const available = process.platform === "win32";
    const result: TierProbeResult = {
      tier: "C",
      available,
      requiresAdmin: false,
      capabilities: this.capabilities,
    };
    if (available) return result;
    return { ...result, reason: "unsupported_platform" };
  }

  async classifyPath(target: string): Promise<"local" | "unc" | "network"> {
    const resolved = assertSafeAbsolutePath(target);
    if (!this.driveType && process.platform !== "win32") return "local";
    const drive = this.driveType ? await this.driveType(resolved) : (await this.broker.classify(resolved)).drive ?? "unknown";
    return pathClassFromDrive(drive);
  }

  async acquireWarmInstance(spec: SandboxLaunchSpec): Promise<SandboxInstance> {
    const worktree = assertSafeAbsolutePath(spec.worktreePath);
    const temp = assertSafeAbsolutePath(spec.tempPath);
    await this.assertLocalDisk(worktree);
    await this.assertLocalDisk(temp);
    const root = path.dirname(worktree);
    if (!attemptRootHasSentinel(root)) throw new AttemptRootForeignError(root);
    const siblings = attemptSiblingPaths(worktree);
    const marker = readAttemptMarker(siblings.markerPath, path.basename(worktree));
    if (!marker) throw new AttemptFolderNotSealedError(worktree, "no sealed record exists");
    if (marker.state !== "sealed") throw new AttemptFolderNotSealedError(worktree, `the record is in state "${marker.state}"`);
    if (!marker.enforced || marker.capabilitySid === null) {
      throw new AttemptFolderNotSealedError(worktree, "the record was not written with Tier C ACLs");
    }
    if (temp !== siblings.tempPath) {
      throw new AttemptFolderNotSealedError(worktree, `temp ${temp} is not the sealed attempt temp ${siblings.tempPath}`);
    }
    // Verified on every acquire, never cached: a mark removed by an earlier command must fail the next one closed.
    // The check also compares the .git pointer and node_modules fingerprints recorded at seal, so a replaced or
    // deleted pointer fails closed before any command runs.
    const inspection = await inspectSealedAttempt(
      { worktreePath: worktree, tempPath: temp },
      marker.capabilitySid,
      createTierCAttemptFolderAcl(this.broker),
      marker.gitPointer,
      marker.fingerprints ?? null,
    );
    if (inspection.problems.length > 0) throw new AttemptFolderAclDriftError(worktree, inspection.problems);
    const key = path.resolve(temp);
    this.inFlightByTemp.set(key, (this.inFlightByTemp.get(key) ?? 0) + 1);
    return { id: spec.attemptId, tier: "C", worktreePath: worktree, tempPath: temp, capabilitySid: marker.capabilitySid };
  }

  async executeCommand(instance: SandboxInstance, command: CommandSpec): Promise<CommandResult> {
    if (!instance.worktreePath || !instance.tempPath || !instance.capabilitySid) {
      throw new TierCLaunchError("Tier C execution requires a prepared warm instance.");
    }
    const scrubbed = buildTierCEnvironment({
      tempPath: instance.tempPath,
      systemRoot: this.systemRoot,
      pathEntries: this.pathEntries ?? [path.join(this.systemRoot, "System32"), executableDirectory(command.executable)],
      extra: { EF_HARNESS_ATTEMPT_ID: instance.id },
    });
    // The guard does not let a process start a child with piped output, which `node --test` does once per file. With
    // no isolation the test files run in the runner's own process. The option exists from Node 23.
    // The low guard does allow it, so tests run there as the project wrote them.
    const isolationOff = command.guard !== "low" && Number(process.versions.node.split(".")[0]) >= 23;
    const env = isolationOff ? { ...scrubbed, NODE_OPTIONS: "--test-isolation=none" } : scrubbed;
    const pidFile = path.join(instance.tempPath, `${command.commandId}.pid`);
    const controlFile = path.join(instance.tempPath, `${command.commandId}.control`);
    // The broker gives the child no output pipes, so the capture wrapper runs inside the sandbox and writes the
    // command's stdout and stderr to files in the attempt temp folder, which the sandbox is allowed to write.
    const wrapperFile = path.join(instance.tempPath, `${command.commandId}.capture.cjs`);
    const stdoutFile = path.join(instance.tempPath, `${command.commandId}.stdout`);
    const stderrFile = path.join(instance.tempPath, `${command.commandId}.stderr`);
    const timeoutMs = command.timeoutMs ?? 60_000;
    fs.writeFileSync(wrapperFile, CAPTURE_WRAPPER);
    const suspend = this.jobManager !== undefined;
    const job = suspend
      ? this.jobManager?.createJob({
          name: `ef-tierc-${instance.id}-${command.commandId}`,
          activeProcessLimit: 64,
        })
      : undefined;
    let jobClosed = false;
    const closeJobOnce = (): void => {
      if (jobClosed || !job || !this.jobManager?.closeJob) return;
      jobClosed = true;
      this.jobManager.closeJob(job);
    };
    // An abort writes "terminate" to the control file. A suspended launch reads it before resume. A non-suspended launch
    // (no job manager) is polled by the broker while it waits, and the broker terminates the wrapper process. The
    // wrapper's own child is not in a job object without a job manager, so it can outlive the wrapper until it exits.
    // That residual is recorded in the attempt report.
    const onAbort = (): void => {
      try {
        if (!fs.existsSync(controlFile)) writeControlFile(controlFile, "terminate");
      } catch {
        // The launch still ends through its timeout or the job close below.
      }
      closeJobOnce();
    };
    let result: Awaited<ReturnType<TierCBrokerApi["launch"]>>;
    try {
      if (command.signal?.aborted) throw new TierCLaunchError("Tier C command was aborted before launch.");
      command.signal?.addEventListener("abort", onAbort, { once: true });
      const launchPromise = this.broker.launch({
        capabilitySid: instance.capabilitySid,
        suspend,
        pidFile,
        controlFile,
        executable: process.execPath,
        commandLine: buildWindowsCommandLine(process.execPath, [
          wrapperFile,
          stdoutFile,
          stderrFile,
          String(timeoutMs),
          command.executable,
          ...command.args,
        ]),
        cwd: instance.worktreePath,
        envText: environmentBlockText(env),
        timeoutMs,
        ...(command.guard === "low" ? { guard: "low" as const } : {}),
      });
      // The pid wait also stops when the launch ends or the command is aborted, so a broker failure before the pid is
      // reported at once (with the broker's own error) instead of after the 15 second wait.
      let launchEnded = false;
      launchPromise.then(
        () => {
          launchEnded = true;
        },
        () => {
          launchEnded = true;
        },
      );
      if (suspend && job && this.jobManager) {
        const pidText = await waitForText(pidFile, 15_000, () => launchEnded || command.signal?.aborted === true);
        if (pidText === null) {
          // Nothing to assign or resume. The broker's result is reported below.
          if (!fs.existsSync(controlFile)) writeControlFile(controlFile, "terminate");
        } else {
          try {
            const pid = Number(pidText);
            if (!Number.isInteger(pid) || pid <= 0) {
              writeControlFile(controlFile, "terminate");
              throw new TierCLaunchError(`Tier C broker returned an invalid pid: ${pidText}`);
            }
            // An abort that landed before assignment must not assign a process to a job that is already closed.
            if (command.signal?.aborted) throw new TierCLaunchError("Tier C command was aborted before it was assigned.");
            this.jobManager.assignProcess(job, pid);
            // An abort that landed while the process was suspended must not be overwritten by "resume".
            if (command.signal?.aborted) throw new TierCLaunchError("Tier C command was aborted before it resumed.");
            writeControlFile(controlFile, "resume");
          } catch (error) {
            if (!fs.existsSync(controlFile)) writeControlFile(controlFile, "terminate");
            await launchPromise.catch(() => undefined);
            throw error;
          }
        }
      }
      result = await launchPromise;
    } finally {
      command.signal?.removeEventListener("abort", onAbort);
      closeJobOnce();
    }
    // A run that was aborted is never reported as a success, even when the broker returned a clean exit code.
    if (command.signal?.aborted) throw new TierCLaunchError("Tier C command was aborted before it finished.");
    if (!result.ok) throw new TierCLaunchError(result.error ?? "Tier C launch failed. The command was not run unsandboxed.");
    return {
      exitCode: result.exitCode ?? 1,
      stdout: readCapture(stdoutFile),
      stderr: readCapture(stderrFile),
      timedOut: result.timedOut === true,
    };
  }

  spawnWrappedProcess(spec: SandboxLaunchSpec): Promise<WrappedProcessHandle> {
    return Promise.reject(new WrappedModeForbiddenOnTierCError(spec.projectId));
  }

  async disposeInstance(instance: SandboxInstance): Promise<void> {
    if (!instance.tempPath) return;
    const key = path.resolve(instance.tempPath);
    const remaining = (this.inFlightByTemp.get(key) ?? 1) - 1;
    if (remaining > 0) {
      this.inFlightByTemp.set(key, remaining);
      return;
    }
    this.inFlightByTemp.delete(key);
    if (!fs.existsSync(instance.tempPath)) return;
    for (const entry of fs.readdirSync(instance.tempPath)) {
      removeTreeWithRetry(path.join(instance.tempPath, entry));
    }
  }

  private async assertLocalDisk(target: string): Promise<void> {
    const kind = await this.classifyPath(target);
    if (kind !== "local") throw new NetworkPathRejectedError(target);
  }
}

/** Runs inside the sandbox: `node wrapper.cjs <stdout> <stderr> <timeoutMs> <file> ...args`. Exit code is the command's. */
const CAPTURE_WRAPPER = `"use strict";
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const [outFile, errFile, timeoutText, file, ...args] = process.argv.slice(2);
const out = fs.openSync(outFile, "w");
const err = fs.openSync(errFile, "w");
const timeout = Number(timeoutText);
const result = spawnSync(file, args, { stdio: ["ignore", out, err], windowsHide: true, timeout: timeout > 0 ? timeout : undefined });
fs.closeSync(out);
fs.closeSync(err);
if (result.error) {
  fs.appendFileSync(errFile, String(result.error.message) + "\\n");
  process.exitCode = 127;
} else if (result.signal) {
  process.exitCode = 1;
} else {
  process.exitCode = result.status ?? 1;
}
`;

/** Output is kept bounded: the last 64 KiB of each stream, which is where failures are reported. */
const CAPTURE_LIMIT_BYTES = 64 * 1024;

function readCapture(file: string): string {
  if (!fs.existsSync(file)) return "";
  const text = fs.readFileSync(file, "utf8");
  return text.length > CAPTURE_LIMIT_BYTES ? text.slice(-CAPTURE_LIMIT_BYTES) : text;
}

/** Writes the control directive through a temp file and an atomic rename, so the broker never reads a partial write. */
function writeControlFile(file: string, text: string): void {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, file);
  } finally {
    if (fs.existsSync(tmp)) fs.rmSync(tmp, { force: true });
  }
}

/** Read errors that are expected while the broker is still creating or renaming the file. Anything else is fatal. */
const TRANSIENT_READ_CODES = new Set(["EBUSY", "EPERM", "EACCES", "ENOENT"]);

/** Resolves with the file's text, or null as soon as `stop` becomes true first. Throws on timeout. */
async function waitForText(file: string, timeoutMs: number, stop: () => boolean): Promise<string | null> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const text = fs.readFileSync(file, "utf8").trim();
      if (text) return text;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "";
      if (!TRANSIENT_READ_CODES.has(code)) throw error;
    }
    if (stop()) return null;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new TierCLaunchError("Timed out waiting for the suspended Tier C process.");
}
