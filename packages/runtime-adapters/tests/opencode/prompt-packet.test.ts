import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { InMemoryWindowsJobObject, OpenCodeRuntimeAdapter } from "../../src/opencode/index.js";
import type { ProviderConnection, StartSessionSpec } from "../../src/opencode/index.js";

const fake = fileURLToPath(new URL("./fake-opencode-acp.mjs", import.meta.url));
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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "oc149-packet-"));
  roots.push(root);
  const worktree = path.join(root, "wt");
  const configDir = path.join(root, "cfg");
  fs.mkdirSync(path.join(worktree, "src"), { recursive: true });
  fs.mkdirSync(configDir, { recursive: true });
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
    attemptId: "attempt-packet",
    taskId: "task-packet",
    worktreePath: paths.worktree,
    configDir: paths.configDir,
    brief: "Create src/hello.ts exporting greet(name: string): string that returns Hello, <name>.",
    writeScope: ["src/hello.ts", "src/index.ts"],
    mustChecklist: ["greet returns a greeting string", "no extra files"],
    pinnedBaseCommitSha: "abc123",
    contextCeilingTokens: 10_000,
    connection: openai(),
    mcp: { url: "http://127.0.0.1:19777/mcp", bearerToken: "attempt-bearer-packet" },
  };
}

describe("first prompt carries the task packet", () => {
  it("delivers the brief, every write-scope entry and every must-checklist item to the runtime", async () => {
    const paths = layout();
    const adapter = new OpenCodeRuntimeAdapter({
      binaryPath: fake,
      connection: openai(),
      jobs: new InMemoryWindowsJobObject(),
      hostEnv: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
    });
    const started = await adapter.startSession(spec(paths));
    // The coordinator turns "implement the brief" text; the packet must come from the spec.
    await adapter.sendTurn(started.sessionId, "Implement the brief now using your write tool.");
    const first = adapter.inspect(started.sessionId).prompts[0] ?? "";
    expect(first).toContain("TASK BRIEF:");
    expect(first).toContain("Create src/hello.ts exporting greet(name: string): string");
    expect(first).toContain("src/hello.ts");
    expect(first).toContain("src/index.ts");
    expect(first).toContain("greet returns a greeting string");
    expect(first).toContain("no extra files");
    expect(first).toContain("Implement the brief now using your write tool.");
    // Later turns stay lean: no duplicate packet.
    await adapter.sendTurn(started.sessionId, "follow up");
    const prompts = adapter.inspect(started.sessionId).prompts;
    expect(prompts[1] ?? "").not.toContain("TASK BRIEF:");
    await adapter.closeSession(started.sessionId);
  });
});
