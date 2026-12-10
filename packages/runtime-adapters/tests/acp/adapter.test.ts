import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  AcpFrameParser,
  AcpHostFsAndTerminalBridge,
  AcpProtocolError,
  DEFAULT_MAX_FILE_BYTES,
  DEFAULT_MAX_FRAME_BYTES,
  LocalLeasedMcpServer,
  LocalPacketSecurityRedactor,
  LocalSkillMounter,
  LocalSupervisionPolicy,
  LocalTurnLog,
  LocalWarmExecutionPool,
  NormalizedRuntimeEventBus,
  SkillMountDeniedError,
  WAITING_FOR_RUN_SLOT,
  assertPermissionBudget,
  DeferredHarnessRunPort,
  createGenericAcpAdapter,
  isAlive,
  resolveDefaultAcpHarness,
} from "../../src/acp/index.js";
import type { AcpRuntimeProfile, HarnessRunPort, SandboxedCommandResult, WindowsJobPort } from "../../src/acp/index.js";

const fakeServer = fileURLToPath(new URL("./fake-acp-server.mjs", import.meta.url));

function worktree(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-acp-"));
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.mkdirSync(path.join(root, ".git", "info"), { recursive: true });
  fs.writeFileSync(path.join(root, "src", "app.ts"), "alpha\nbeta\ngamma\n", "utf8");
  fs.writeFileSync(path.join(root, "README.md"), "readme", "utf8");
  return root;
}

function profile(): AcpRuntimeProfile {
  return {
    id: "generic",
    command: process.execPath,
    args: [fakeServer],
    version: "1.2.0",
    envAllowlist: ["PATH", "Path", "PATHEXT", "SystemRoot", "SYSTEMROOT", "COMSPEC", "WINDIR", "TEMP", "TMP"],
    quirks: {
      protocolVersion: 1,
      mcpTransport: "http",
      tolerateStdoutBanner: true,
      steerMethod: "queue",
    },
  };
}

function recordingHarness(hold?: (command: string) => Promise<void>): HarnessRunPort & { commands: string[] } {
  const commands: string[] = [];
  return {
    commands,
    executeSandboxedCommand(request): Promise<SandboxedCommandResult> {
      commands.push(request.command);
      const run = async (): Promise<SandboxedCommandResult> => {
        if (hold && request.command.startsWith("node hold")) await hold(request.command);
        if (request.signal?.aborted) {
          return {
            exitCode: 1,
            timedOut: false,
            stdoutSummary: "",
            stderrSummary: "killed",
            commandId: "killed",
            durationMs: 1,
          };
        }
        return {
          exitCode: 0,
          timedOut: false,
          stdoutSummary: request.command === "vitest run" ? "vitest-ok" : "ok",
          stderrSummary: "",
          commandId: `cmd-${commands.length}`,
          durationMs: 1,
        };
      };
      return run();
    },
  };
}

describe("ACP supervision and mounts", () => {
  it("allows in-scope edits and vitest, and rejects escapes", () => {
    const root = worktree();
    const linkParent = fs.mkdtempSync(path.join(os.tmpdir(), "ef-acp-link-"));
    const secret = path.join(linkParent, "secret.txt");
    fs.writeFileSync(secret, "hidden", "utf8");
    fs.symlinkSync(linkParent, path.join(root, "escape"), "junction");
    const policy = new LocalSupervisionPolicy();
    const context = {
      worktreeRoot: root,
      writeScope: ["src/**"],
      mode: "wrapped" as const,
      homeDir: os.homedir(),
    };
    for (let index = 0; index < 5; index += 1) {
      policy.decide(context, { kind: "read", path: path.join(root, "src", "app.ts") });
      policy.decide(context, { kind: "edit", path: path.join(root, "src", "app.ts") });
    }
    const read = policy.decide(context, { kind: "read", path: path.join(root, "src", "app.ts") });
    const write = policy.decide(context, { kind: "edit", path: path.join(root, "src", "app.ts") });
    const ssh = policy.decide(context, { kind: "read", path: path.join(os.homedir(), ".ssh", "id_ed25519") });
    const outside = policy.decide(context, { kind: "edit", path: path.join(root, "README.md") });
    const symlink = policy.decide(context, { kind: "read", path: path.join(root, "escape", "secret.txt") });
    const push = policy.decide(context, { kind: "shell", command: "git push --force origin main" });
    const vitest = policy.decide(context, { kind: "shell", command: "vitest run" });
    const install = policy.decide(context, { kind: "shell", command: "pnpm add axios" });
    expect(read.effect).toBe("allow");
    expect(write.effect).toBe("allow");
    // The budget is asserted on an injected clock, so the result never depends on how loaded the machine is. A decision
    // that takes 1.5 ms passes strict mode; one that takes 2.5 ms fails it. Production only reports an overrun.
    const onBudget = new LocalSupervisionPolicy({ now: steppingClock(1.5) });
    const overBudget = new LocalSupervisionPolicy({ now: steppingClock(2.5) });
    const readRequest = { kind: "read" as const, path: path.join(root, "src", "app.ts") };
    const editRequest = { kind: "edit" as const, path: path.join(root, "src", "app.ts") };
    expect(() =>
      assertPermissionBudget(onBudget.decide(context, readRequest), { kind: "read", strict: true }),
    ).not.toThrow();
    expect(() =>
      assertPermissionBudget(overBudget.decide(context, editRequest), { kind: "edit", strict: true }),
    ).toThrow("supervision exceeded 2 ms (2.500 ms)");
    expect(ssh.effect).toBe("deny");
    expect(outside.effect).toBe("deny");
    expect(symlink.effect).toBe("deny");
    expect(push.effect).toBe("deny");
    expect(vitest.effect).toBe("redirect");
    expect(install.effect).toBe("deny");
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(linkParent, { recursive: true, force: true });
  });

  it("mounts vetted skills inside the worktree exclude list and refuses global config", () => {
    const root = worktree();
    const mounter = new LocalSkillMounter();
    const mounted = mounter.mount({
      worktreeRoot: root,
      attemptId: "attempt-1",
      skills: [
        { skillId: "alpha", vetted: true, files: [{ relativePath: "skill.md", text: "Use the worktree." }] },
        { skillId: "beta", vetted: true, files: [{ relativePath: "skill.md", text: "Stay local." }] },
      ],
    });
    expect(mounted.mountPath.startsWith(root)).toBe(true);
    expect(fs.existsSync(path.join(mounted.mountPath, "alpha", "skill.md"))).toBe(true);
    const exclude = fs.readFileSync(mounted.excludePath, "utf8");
    expect(exclude).toContain("/.ef-skills/");
    expect(() =>
      mounter.mount({
        worktreeRoot: root,
        attemptId: "attempt-2",
        skills: [
          { skillId: "a", vetted: true, files: [] },
          { skillId: "b", vetted: true, files: [] },
          { skillId: "c", vetted: true, files: [] },
        ],
      }),
    ).toThrow(SkillMountDeniedError);
    expect(() =>
      mounter.mount({
        worktreeRoot: root,
        attemptId: "attempt-3",
        skills: [{ skillId: "raw", vetted: false, files: [{ relativePath: "skill.md", text: "no" }] }],
      }),
    ).toThrow(SkillMountDeniedError);
    const globalPath = path.join(os.homedir(), ".codex", "ef-acp-should-not-exist");
    expect(() =>
      mounter.mount({
        worktreeRoot: globalPath,
        attemptId: "attempt-4",
        skills: [{ skillId: "alpha", vetted: true, files: [{ relativePath: "skill.md", text: "no" }] }],
      }),
    ).toThrow(SkillMountDeniedError);
    expect(fs.existsSync(globalPath)).toBe(false);
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("rejects oversized frames and keeps stderr out of the parser", () => {
    expect(DEFAULT_MAX_FRAME_BYTES).toBe(8 * 1024 * 1024);
    expect(DEFAULT_MAX_FILE_BYTES).toBe(4 * 1024 * 1024);
    const parser = new AcpFrameParser(64);
    const banner = parser.push(Buffer.from('Welcome to Agent v1.2!\n{"jsonrpc":"2.0","id":1,"result":{}}\n'));
    expect(banner.error).toBeNull();
    expect(banner.messages).toHaveLength(1);
    expect(parser.startupBanners).toEqual(["Welcome to Agent v1.2!"]);
    const corrupt = new AcpFrameParser(64);
    corrupt.push(Buffer.from('{"jsonrpc":"2.0","method":"session/update"}\n'));
    const broken = corrupt.push(Buffer.from("NOT_JSON\n"));
    expect(broken.error).toBeInstanceOf(AcpProtocolError);
    expect(broken.error && "code" in broken.error ? broken.error.code : "").toBe("framing_corruption");
    const huge = new AcpFrameParser(32);
    const oversized = huge.push(Buffer.from(`${"x".repeat(40)}\n`));
    expect(oversized.error).toBeInstanceOf(AcpProtocolError);
    expect(oversized.error && "code" in oversized.error ? oversized.error.code : "").toBe("oversized_frame");
  });
});

describe("host fs bridge byte cap", () => {
  it("rejects a write above the configured cap and slices line ranges", () => {
    const root = worktree();
    const events = new NormalizedRuntimeEventBus();
    const bridge = new AcpHostFsAndTerminalBridge(
      new LocalSupervisionPolicy(),
      recordingHarness(),
      new TrackingJob(),
      events,
      new LocalPacketSecurityRedactor(),
      new LocalWarmExecutionPool(2),
      32,
    );
    const session = {
      sessionId: "sess",
      attemptId: "attempt",
      taskId: "task",
      worktreeRoot: root,
      cwd: root,
      writeScope: ["src/**"],
      mode: "wrapped" as const,
      jobId: "job-sess",
    };
    const read = bridge.readTextFile(session, { sessionId: "sess", path: path.join(root, "src", "app.ts"), line: 2, limit: 1 });
    expect(read.content).toBe("beta");
    expect(() =>
      bridge.writeTextFile(session, {
        sessionId: "sess",
        path: path.join(root, "src", "app.ts"),
        content: "0123456789".repeat(4),
      }),
    ).toThrow(/byte cap/);
    fs.rmSync(root, { recursive: true, force: true });
  });
});

class TrackingJob implements WindowsJobPort {
  private readonly jobs = new Map<string, Set<number>>();

  create(sessionId: string): { readonly jobId: string } {
    const jobId = `job-${sessionId}`;
    if (this.jobs.has(jobId)) throw new Error(`Job ${jobId} already exists`);
    this.jobs.set(jobId, new Set());
    return { jobId };
  }

  attach(jobId: string, pid: number): void {
    const pids = this.jobs.get(jobId);
    if (!pids) throw new Error(`Unknown job ${jobId}`);
    pids.add(pid);
  }

  list(jobId: string): readonly number[] {
    return [...(this.jobs.get(jobId) ?? [])].filter((pid) => isAlive(pid));
  }

  activeChildCount(jobId: string): number {
    return this.list(jobId).length;
  }

  kill(jobId: string, reason: string): readonly number[] {
    void reason;
    const pids = [...(this.jobs.get(jobId) ?? [])];
    for (const pid of pids) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        continue;
      }
    }
    this.jobs.set(jobId, new Set());
    return pids;
  }

  close(jobId: string): void {
    this.kill(jobId, "close");
    this.jobs.delete(jobId);
  }
}

describe("turn log redaction", () => {
  it("stores only redacted wire text", () => {
    const redactor = new LocalPacketSecurityRedactor();
    redactor.register("mcp-bearer", "ef_attempt_visible_token");
    const log = new LocalTurnLog(redactor);
    log.append({ sessionId: "sess", kind: "acp_wire", text: "Bearer ef_attempt_visible_token" });
    expect(log.text("sess")).toContain("[REDACTED:mcp-bearer]");
    expect(log.text("sess")).not.toContain("ef_attempt_visible_token");
  });
});

describe("default ACP harness resolution (named recording double; no real sandbox)", () => {
  const request = { attemptId: "a", taskId: "t", worktreePath: os.tmpdir(), command: "vitest run" };

  it("does not cache a rejected resolution, so the next command resolves again", async () => {
    let attempts = 0;
    const deferred = new DeferredHarnessRunPort(async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("transient probe error");
      return recordingHarness();
    });
    await expect(deferred.executeSandboxedCommand(request)).rejects.toThrow("transient probe error");
    const ok = await deferred.executeSandboxedCommand(request);
    expect(ok.exitCode).toBe(0);
    expect(attempts).toBe(2);
  });

  it("the explicit allowUnsandboxed opt-in resolves to the unsandboxed engine with tier none", async () => {
    const resolved = await resolveDefaultAcpHarness({ allowUnsandboxed: true });
    expect(resolved.mode).toBe("unsandboxed");
    expect(resolved.tier).toBe("none");
  });

  it("dispose closes the harness port it was given", async () => {
    let closed = 0;
    const adapter = createGenericAcpAdapter({
      profile: profile(),
      harness: {
        ...recordingHarness(),
        close: () => {
          closed += 1;
        },
      },
    });
    await adapter.dispose();
    expect(closed).toBe(1);
  });
});

/** A clock whose two reads around one decision differ by `elapsedMs`, so every decision takes exactly that long. */
function steppingClock(elapsedMs: number): () => number {
  let reads = 0;
  return () => {
    reads += 1;
    return reads % 2 === 1 ? 0 : elapsedMs;
  };
}
