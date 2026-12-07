import { spawn, spawnSync } from "node:child_process";
import type {
  CertificationReceipt,
  CombinationProjectKind,
  DeferredOsAssertion,
} from "./types.js";

export interface Phase9ProbeRequest {
  readonly runId: string;
  readonly projectKind: CombinationProjectKind;
  readonly repoRoot: string;
  readonly verifiedHeadSha: string;
  readonly buildCommand?: string;
  readonly launchCommand?: { readonly command: string; readonly args: readonly string[] };
  readonly httpProbeUrl?: string;
  readonly openFindings: number;
  readonly pendingPatches: number;
  readonly incompleteTasks: number;
  readonly deferredOsAssertions?: readonly DeferredOsAssertion[];
  readonly developerSignedOffDeferredOs?: boolean;
  readonly customProbe?: () => Promise<{
    readonly ok: boolean;
    readonly consoleErrors: number;
    readonly server5xxErrors: number;
    readonly probesPassed: readonly string[];
  }>;
}

export function isCertificationReadyToLand(receipt: CertificationReceipt): {
  readonly ok: boolean;
  readonly reasons: readonly string[];
} {
  const reasons: string[] = [];
  if (!receipt.productExecuted) reasons.push("product_not_executed");
  if (!receipt.workingTreeClean) reasons.push("working_tree_dirty");
  if (receipt.leakedPids > 0) reasons.push(`leaked_pids(${receipt.leakedPids})`);
  if (receipt.openFindings > 0) reasons.push(`open_findings(${receipt.openFindings})`);
  if (receipt.pendingPatches > 0) reasons.push(`pending_patches(${receipt.pendingPatches})`);
  if (receipt.incompleteTasks > 0) reasons.push(`incomplete_tasks(${receipt.incompleteTasks})`);
  if (receipt.consoleErrors > 0) reasons.push(`console_errors(${receipt.consoleErrors})`);
  if (receipt.server5xxErrors > 0) reasons.push(`server_5xx_errors(${receipt.server5xxErrors})`);
  if (receipt.deferredOsAssertions.length > 0 && !receipt.developerSignedOffDeferredOs) {
    reasons.push(`unverified_deferred_os_assertions(${receipt.deferredOsAssertions.length})`);
  }
  return { ok: reasons.length === 0, reasons };
}

export class Phase9Certifier {
  async certify(req: Phase9ProbeRequest): Promise<CertificationReceipt> {
    const probesPassed: string[] = [];
    let productExecuted = false;
    let consoleErrors = 0;
    let server5xxErrors = 0;
    let leakedPids = 0;

    const statusRes = spawnSync("git", ["-C", req.repoRoot, "status", "--porcelain=v1"], {
      encoding: "utf8",
      windowsHide: true,
      shell: false,
    });
    const workingTreeClean = statusRes.status === 0 && statusRes.stdout.trim().length === 0;

    if (req.buildCommand) {
      const isWin = process.platform === "win32";
      const buildRes = spawnSync(
        isWin ? "cmd.exe" : "sh",
        isWin ? ["/d", "/s", "/c", req.buildCommand] : ["-c", req.buildCommand],
        {
          cwd: req.repoRoot,
          encoding: "utf8",
          windowsHide: true,
          shell: false,
        },
      );
      if (buildRes.status !== 0) {
        return {
          runId: req.runId,
          projectKind: req.projectKind,
          verifiedHeadSha: req.verifiedHeadSha,
          productExecuted: false,
          workingTreeClean,
          leakedPids: 0,
          openFindings: req.openFindings,
          pendingPatches: req.pendingPatches,
          incompleteTasks: req.incompleteTasks,
          deferredOsAssertions: req.deferredOsAssertions ?? [],
          developerSignedOffDeferredOs: req.developerSignedOffDeferredOs ?? false,
          consoleErrors: 1,
          server5xxErrors: 0,
          probesPassed: [],
          certifiedAt: Date.now(),
        };
      }
      probesPassed.push("build_package");
    }

    if (req.launchCommand) {
      const child = spawn(req.launchCommand.command, [...req.launchCommand.args], {
        cwd: req.repoRoot,
        windowsHide: true,
        shell: false,
        stdio: ["ignore", "pipe", "pipe"],
      });

      try {
        if (req.httpProbeUrl) {
          const ok = await this.pollHttp(req.httpProbeUrl, 5000);
          if (ok) {
            productExecuted = true;
            probesPassed.push(`http_probe:${req.httpProbeUrl}`);
          } else {
            server5xxErrors += 1;
          }
        } else {
          const exitCode = await new Promise<number>((resolve) => {
            child.once("exit", (code) => resolve(code ?? 1));
            child.once("error", () => resolve(1));
          });
          if (exitCode === 0) {
            productExecuted = true;
            probesPassed.push(`cli_launch:${req.projectKind}`);
          }
        }
      } finally {
        if (child.exitCode === null && child.pid !== undefined) {
          child.kill("SIGTERM");
          const exited = await new Promise<boolean>((resolve) => {
            const t = setTimeout(() => resolve(false), 1500);
            child.once("exit", () => {
              clearTimeout(t);
              resolve(true);
            });
          });
          if (!exited) {
            child.kill("SIGKILL");
            leakedPids += 1;
          }
        }
      }
    }

    if (req.customProbe) {
      const custom = await req.customProbe();
      consoleErrors += custom.consoleErrors;
      server5xxErrors += custom.server5xxErrors;
      if (custom.ok) {
        productExecuted = true;
        probesPassed.push(...custom.probesPassed);
      }
    }

    return {
      runId: req.runId,
      projectKind: req.projectKind,
      verifiedHeadSha: req.verifiedHeadSha,
      productExecuted,
      workingTreeClean,
      leakedPids,
      openFindings: req.openFindings,
      pendingPatches: req.pendingPatches,
      incompleteTasks: req.incompleteTasks,
      deferredOsAssertions: req.deferredOsAssertions ?? [],
      developerSignedOffDeferredOs: req.developerSignedOffDeferredOs ?? false,
      consoleErrors,
      server5xxErrors,
      probesPassed,
      certifiedAt: Date.now(),
    };
  }

  private async pollHttp(url: string, timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const res = await fetch(url);
        if (res.status >= 200 && res.status < 500) {
          return true;
        }
      } catch {
        // retry until deadline
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    return false;
  }
}
