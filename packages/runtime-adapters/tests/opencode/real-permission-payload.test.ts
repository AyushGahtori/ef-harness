import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { InMemoryWindowsJobObject, OpenCodeRuntimeAdapter } from "../../src/opencode/index.js";
import type { ProviderConnection, StartSessionSpec } from "../../src/opencode/index.js";

const fake = fileURLToPath(new URL("./fake-opencode-real-permission.mjs", import.meta.url));
const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try {
        fs.rmSync(root, { recursive: true, force: true });
        break;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if ((code !== "EPERM" && code !== "EBUSY") || attempt === 19) throw error;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
  }
});

function layout(): { worktree: string; configDir: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "oc149-real-perm-"));
  roots.push(root);
  const worktree = path.join(root, "wt");
  const configDir = path.join(root, "cfg");
  fs.mkdirSync(path.join(worktree, "src"), { recursive: true });
  fs.writeFileSync(path.join(worktree, "README.md"), "# seed\n");
  fs.mkdirSync(configDir, { recursive: true });
  const git = (args: string[]) => spawnSync("git", args, { cwd: worktree, encoding: "utf8", windowsHide: true });
  git(["init", "--initial-branch=main"]);
  git(["add", "."]);
  git(["-c", "user.email=a@b", "-c", "user.name=a", "commit", "-m", "init"]);
  return { worktree, configDir };
}

function openai(): ProviderConnection {
  return {
    connectionId: "conn-openai",
    provider: "openai",
    model: "gpt-test",
    baseUrl: "http://127.0.0.1:18080/v1",
    apiKey: "provider-key-openai",
    paid: true,
  };
}

function spec(paths: { worktree: string; configDir: string }): StartSessionSpec {
  return {
    attemptId: "attempt-real-perm",
    taskId: "task-real-perm",
    worktreePath: paths.worktree,
    configDir: paths.configDir,
    brief: "Create src/hello.ts",
    writeScope: ["src/hello.ts"],
    mustChecklist: [],
    pinnedBaseCommitSha: "abc123",
    contextCeilingTokens: 10_000,
    connection: openai(),
    mcp: { url: "http://127.0.0.1:19777/mcp", bearerToken: "attempt-bearer-real" },
  };
}

function build(): OpenCodeRuntimeAdapter {
  return new OpenCodeRuntimeAdapter({
    binaryPath: fake,
    versionPolicy: { minVersion: "1.19.0", denylist: [] },
    connection: openai(),
    // Real Win32 job objects are not assignable on this Windows host; in-memory is the
    // documented substitute and keeps these replay tests free of ambient job-object noise.
    jobs: new InMemoryWindowsJobObject(),
    hostEnv: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
  });
}

describe("opencode 1.19 payload contract", () => {
  it("allows the realised edit, refuses the delegated fs write, and lands a real git diff", async () => {
    const paths = layout();
    const adapter = build();
    const started = await adapter.startSession(spec(paths));
    const turn = await adapter.sendTurn(started.sessionId, "Create the file src/hello.ts.");
    expect(turn.stopReason).toBe("end_turn");
    const seen = adapter.inspect(started.sessionId);
    const inScope = seen.decisions.find((item) => item.requestId === "oc-tool-in-scope");
    expect(inScope).toMatchObject({ tool: "edit", decision: "allow", acpOutcome: "allow_once", reason: "write_scope" });
    const outOfScope = seen.decisions.find((item) => item.requestId === "oc-tool-out-of-scope");
    expect(outOfScope).toMatchObject({ decision: "deny", acpOutcome: "reject_once", reason: "outside write_scope" });
    expect(fs.existsSync(path.join(paths.worktree, "src", "other.ts"))).toBe(false);
    // Least privilege: opencode only honours once/always, so an allow must be exactly "once".
    expect(seen.stderr).toContain("REPLY oc-tool-in-scope once");
    expect(seen.stderr).not.toContain("REPLY oc-tool-in-scope always");
    expect(seen.stderr).toContain("REPLY oc-tool-out-of-scope reject");
    // We advertise no fs capability, so a delegated write must fail loudly instead of pretending.
    expect(seen.stderr).toContain("FS_WRITE error");
    const file = path.join(paths.worktree, "src", "hello.ts");
    expect(fs.existsSync(file)).toBe(true);
    expect(fs.readFileSync(file, "utf8")).toContain("export function greet");
    const status = spawnSync("git", ["status", "--porcelain"], { cwd: paths.worktree, encoding: "utf8", windowsHide: true });
    expect(status.stdout.trim().length).toBeGreaterThan(0);
    const events = [];
    for await (const event of adapter.events(started.sessionId)) {
      events.push(event);
      if (event.type === "turn_completed") break;
    }
    expect(events.some((event) => event.type === "tool_call_started")).toBe(true);
    // file_edited fires only after the runtime reports the completed diff, never on approval.
    expect(events.some((event) => event.type === "file_edited")).toBe(true);
    await adapter.closeSession(started.sessionId);
  });
});
