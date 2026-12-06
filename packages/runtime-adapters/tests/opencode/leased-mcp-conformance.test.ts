import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { openAttemptMcpLease } from "../../src/acp/os-boundary.js";
import { InMemoryWindowsJobObject, OpenCodeRuntimeAdapter } from "../../src/opencode/index.js";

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

describe("OpenCode v2 leased MCP conformance (kb.*, harness.*)", () => {
  it("passes the leased ef-harness MCP endpoint and bearer token via ACP session/new and answers kb.search + harness.get_brief", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "oc-mcp-conf-"));
    roots.push(root);
    const worktree = path.join(root, "wt");
    const configDir = path.join(root, "cfg");
    fs.mkdirSync(path.join(worktree, "src"), { recursive: true });
    fs.mkdirSync(configDir, { recursive: true });

    const lease = await openAttemptMcpLease({
      projectId: "proj-mcp",
      taskId: "task-mcp-1",
      attemptId: "att-mcp-1",
      epoch: 1,
      worktreePath: worktree,
      baseCommit: "abc1234",
      goal: "Verify leased kb.* and harness.* tools",
      writeScope: ["src/**"],
      tools: ["kb.get", "kb.search", "harness.run", "harness.read_result"],
    });

    try {
      const adapter = new OpenCodeRuntimeAdapter({
        binaryPath: fake,
        jobs: new InMemoryWindowsJobObject(),
        connection: {
          connectionId: "conn-openai",
          provider: "openai",
          model: "gpt-test",
          baseUrl: "http://127.0.0.1:18080/v1",
          apiKey: "provider-key-openai",
          paid: true,
        },
        hostEnv: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
      });

      const started = await adapter.startSession({
        attemptId: "att-mcp-1",
        taskId: "task-mcp-1",
        worktreePath: worktree,
        configDir,
        brief: "Verify leased MCP tools",
        writeScope: ["src/**"],
        mustChecklist: ["MUST verify leased MCP"],
        pinnedBaseCommitSha: "abc1234",
        contextCeilingTokens: 10_000,
        connection: {
          connectionId: "conn-openai",
          provider: "openai",
          model: "gpt-test",
          baseUrl: "http://127.0.0.1:18080/v1",
          apiKey: "provider-key-openai",
          paid: true,
        },
        mcp: { url: lease.url, bearerToken: lease.bearerToken },
      });

      try {
        const turn = await adapter.sendTurn(started.sessionId, "MODE:mcp-call");
        expect(turn.stopReason).toBe("end_turn");

        const seen = adapter.inspect(started.sessionId);
        expect(seen.stderr).toContain("MCP_INIT:200");
        expect(seen.stderr).toContain("MCP_KB:200:");
        expect(seen.stderr).toContain("kb.search");
        expect(seen.stderr).toContain("MCP_HARNESS:200:");
        expect(seen.stderr).toContain("NotFound");
        expect(seen.stderr).not.toContain("-32602");

        // Unauthenticated request to the leased MCP server must be rejected.
        const unauth = await fetch(lease.url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
        });
        expect(unauth.status).toBe(401);
      } finally {
        await adapter.closeSession(started.sessionId);
      }
    } finally {
      await lease.close();
    }
  });
});
