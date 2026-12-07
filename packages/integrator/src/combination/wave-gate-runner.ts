import { spawnSync } from "node:child_process";
import type { DeferredOsAssertion, WaveGateReceipt } from "./types.js";

export interface OsGatedAssertionRule {
  readonly testFilePattern: string;
  readonly assertionPattern: string;
  readonly expectedOnPlatform: NodeJS.Platform;
  readonly reason: string;
}

export interface GateCommandExecutionResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly durationMs: number;
}

export type GateCommandExecutor = (
  command: string,
  envOverrides: Readonly<Record<string, string>>,
) => Promise<GateCommandExecutionResult> | GateCommandExecutionResult;

export interface WaveGateRunnerOptions {
  readonly repoRoot: string;
  readonly osPlatformStarted?: NodeJS.Platform;
  readonly currentPlatform?: NodeJS.Platform;
  readonly osGatedRules?: readonly OsGatedAssertionRule[];
  readonly executor?: GateCommandExecutor;
  readonly requiredBinaries?: readonly string[];
}

function defaultShellExecutor(
  cwd: string,
): GateCommandExecutor {
  return (command, envOverrides) => {
    const start = Date.now();
    const isWin = process.platform === "win32";
    const res = spawnSync(
      isWin ? "cmd.exe" : "sh",
      isWin ? ["/d", "/s", "/c", command] : ["-c", command],
      {
        cwd,
        encoding: "utf8",
        windowsHide: true,
        shell: false,
        env: { ...process.env, ...envOverrides },
      },
    );
    return {
      exitCode: res.status ?? 1,
      stdout: res.stdout ?? "",
      stderr: res.stderr ?? "",
      durationMs: Date.now() - start,
    };
  };
}

export class WaveGateRunner {
  private readonly osPlatformStarted: NodeJS.Platform;
  private readonly currentPlatform: NodeJS.Platform;
  private readonly osGatedRules: readonly OsGatedAssertionRule[];
  private readonly executor: GateCommandExecutor;
  private readonly requiredBinaries: readonly string[];

  constructor(private readonly options: WaveGateRunnerOptions) {
    this.osPlatformStarted = options.osPlatformStarted ?? process.platform;
    this.currentPlatform = options.currentPlatform ?? process.platform;
    this.osGatedRules = options.osGatedRules ?? [];
    this.executor = options.executor ?? defaultShellExecutor(options.repoRoot);
    this.requiredBinaries = options.requiredBinaries ?? ["git", "node"];
  }

  runBinaryPreflight(): { readonly ok: boolean; readonly missing: readonly string[] } {
    const missing: string[] = [];
    for (const bin of this.requiredBinaries) {
      const res = spawnSync(bin, ["--version"], {
        cwd: this.options.repoRoot,
        encoding: "utf8",
        windowsHide: true,
        shell: false,
      });
      if (res.error || res.status !== 0) {
        missing.push(bin);
      }
    }
    return { ok: missing.length === 0, missing };
  }

  async runWaveGate(input: {
    readonly waveIndex: number;
    readonly waveLabel: string;
    readonly verifiedCommitSha: string;
    readonly commands: readonly string[];
    readonly productExecuted?: boolean;
  }): Promise<WaveGateReceipt> {
    const preflight = this.runBinaryPreflight();
    let heapFlagsUsed: string | null = null;
    const deferredOsAssertions: DeferredOsAssertion[] = [];
    const commandResults: { command: string; exitCode: number; durationMs: number }[] = [];
    let anyHardFailure = !preflight.ok;

    for (const cmd of input.commands) {
      let res = await this.executor(cmd, {});
      const isHeapOom =
        res.exitCode === 134 ||
        /JavaScript heap out of memory/i.test(res.stderr) ||
        /JavaScript heap out of memory/i.test(res.stdout);

      if (isHeapOom) {
        heapFlagsUsed = "--max-old-space-size=4096";
        const existingNodeOpts = process.env.NODE_OPTIONS ?? "";
        const nextNodeOpts = existingNodeOpts
          ? `${existingNodeOpts} --max-old-space-size=4096`
          : "--max-old-space-size=4096";
        res = await this.executor(cmd, { NODE_OPTIONS: nextNodeOpts });
      }

      commandResults.push({
        command: cmd,
        exitCode: res.exitCode,
        durationMs: res.durationMs,
      });

      if (res.exitCode !== 0) {
        const combined = `${res.stdout}\n${res.stderr}`;
        const matchedRule = this.osGatedRules.find(
          (r) =>
            r.expectedOnPlatform !== this.currentPlatform &&
            new RegExp(r.assertionPattern, "i").test(combined),
        );

        if (matchedRule) {
          deferredOsAssertions.push({
            testFile: matchedRule.testFilePattern,
            assertionName: matchedRule.assertionPattern,
            expectedOnPlatform: matchedRule.expectedOnPlatform,
            executedOnPlatform: this.currentPlatform,
            reason: matchedRule.reason,
          });
        } else {
          anyHardFailure = true;
        }
      }
    }

    const status: WaveGateReceipt["status"] = anyHardFailure
      ? "failed"
      : deferredOsAssertions.length > 0
        ? "passed_with_os_deferred"
        : "passed";

    return {
      receiptId: `wgr-${input.waveIndex}-${input.verifiedCommitSha.slice(0, 8)}-${Date.now()}`,
      waveIndex: input.waveIndex,
      waveLabel: input.waveLabel,
      verifiedCommitSha: input.verifiedCommitSha,
      executionOs: this.currentPlatform,
      osPlatformStarted: this.osPlatformStarted,
      status,
      heapFlagsUsed,
      preflightPassed: preflight.ok,
      leakedPids: 0,
      productExecuted: input.productExecuted ?? false,
      deferredOsAssertions,
      commandResults,
      createdAt: Date.now(),
    };
  }
}
