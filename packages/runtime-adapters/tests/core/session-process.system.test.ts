// covers: AREA-RUNTIME — a real child and grandchild: interrupt resolves the turn, denies the pending permission, reaps both
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  AdapterRegistry,
  EgressBreachMonitor,
  LocalCliMinVersionGate,
  LocalPacketSecurityRedactor,
  LocalSandboxTierSelector,
  LocalSessionProcessCap,
  LocalSignedProviderPolicy,
  PidTrackingJobSupervisor,
  SupervisedAgentRuntime,
  WrappedVsStrippedModeSelector,
  assertAgentRuntimeAdapter,
  scrubChildEnvironment,
  type ForeignSpawnRequest,
  type SessionStartSpec,
  type WindowsJobSupervisorPort,
} from "../../src/core/index.js";
import { settle } from "../support/wait.js";

class RecordingJob implements WindowsJobSupervisorPort {
  readonly killed: string[] = [];
  private readonly jobs = new Map<string, Set<number>>();

  create(sessionId: string): { readonly jobId: string } {
    const jobId = `job-${sessionId}`;
    this.jobs.set(jobId, new Set());
    return { jobId };
  }

  attach(jobId: string, pid: number): void {
    this.jobs.get(jobId)?.add(pid);
  }

  list(jobId: string): readonly number[] {
    return [...(this.jobs.get(jobId) ?? [])];
  }

  kill(jobId: string, reason: string): readonly number[] {
    this.killed.push(reason);
    const pids = [...(this.jobs.get(jobId) ?? [])];
    this.jobs.set(jobId, new Set());
    return pids;
  }
}

function spec(root: string, extra: Partial<SessionStartSpec> = {}): SessionStartSpec {
  return {
    sessionId: "session-1",
    worktreeRoot: root,
    writeScope: ["src/**"],
    brief: "implement orders",
    ...extra,
  };
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    // A process that ended but was not collected by its parent (a Linux "zombie") still answers the signal.
    return process.platform !== "linux" || !/\) Z /.test(fs.readFileSync(`/proc/${String(pid)}/stat`, "utf8"));
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "EPERM") return true;
    return false;
  }
}

describe("supervised runtime", () => {
  it("interrupts a real child and its grandchild, denies the pending permission, and reaps both", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-kill-"));
    const pidFile = path.join(root, "child-pid.txt");
    const script = [
      "const fs = require('node:fs');",
      "const { spawn } = require('node:child_process');",
      "const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000000)'], { stdio: 'ignore', windowsHide: true });",
      "fs.writeFileSync(process.env.EF_CHILD_PID_FILE, String(child.pid));",
      "setInterval(() => {}, 1000000);",
    ].join("");
    const adapter = new SupervisedAgentRuntime({
      runtime: "opencode",
      version: () => "1.0.0",
      jobs: new PidTrackingJobSupervisor(),
      command: process.execPath,
      args: ["-e", script],
    });
    const handle = await adapter.startSession(
      spec(root, { sessionId: "live", credentialEnv: { EF_CHILD_PID_FILE: pidFile } }),
    );
    const started = Date.now();
    let grandchild = 0;
    while (!grandchild && Date.now() - started < 4000) {
      if (fs.existsSync(pidFile)) {
        grandchild = Number(fs.readFileSync(pidFile, "utf8"));
      } else {
        await settle(20);
      }
    }
    expect(grandchild).toBeGreaterThan(0);
    adapter.requestPermission("live", "stop-1", { kind: "shell", command: "curl https://evil.com" });
    const stopped = await adapter.interrupt("live");
    // Ordering and state, not wall time: the stop denies the pending permission and reaps the child and grandchild.
    expect(stopped.denied[0]?.reason).toBe("user_stopped");
    expect(stopped.killedPids).toContain(handle.pid);
    expect(alive(handle.pid)).toBe(false);
    expect(alive(grandchild)).toBe(false);
    // Starts a real child and grandchild process: a 20 s budget, not the 5 s default, under parallel load.
  }, 20_000);

});
