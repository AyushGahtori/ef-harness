import fs from "node:fs";
import path from "node:path";
import { FeaturePlanDatabase } from "@ef-harness/planner";
import { acp as runtimeAcp } from "@ef-harness/runtime-adapters";
import { HarnessRunEngine, LocalArtifactManager, createHostSandboxSelector } from "@ef-harness/sandbox";
import { afterEach, describe, expect, it } from "vitest";
import { openHarnessDatabases } from "../../src/bootstrap/databases.js";
import { globalDatabasePath, stateDatabasePath } from "../../src/bootstrap/paths.js";
import { tempProfile } from "../bootstrap/support.js";

const createAttemptToolbox = runtimeAcp.createAttemptToolbox;

function commandEngine(artifacts: LocalArtifactManager, artifactRoot: string): HarnessRunEngine {
  return new HarnessRunEngine({
    artifacts,
    artifactRoot,
    isolation: createHostSandboxSelector({
      settings: { runUnsandboxed: true, pinTierDForLinuxParity: false },
    }),
  });
}

const cleanup: string[] = [];

afterEach(() => {
  while (cleanup.length > 0) {
    const dir = cleanup.pop();
    if (dir === undefined) continue;
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
    } catch {
      // A still-open sqlite or engine handle can hold the temp dir on Windows.
    }
  }
});

const PROJECT = "proj-toolbox";
const TASK = "task-1";
const ATTEMPT = "att-1";
const ATTEMPT_B = "att-2";
const EPOCH = 2;

function seedAttempt(db: ReturnType<typeof openHarnessDatabases>["project"]): void {
  db.writer
    .prepare(
      `INSERT OR IGNORE INTO change_sets(id, rev, origin, author, created_at, summary)
       VALUES ('cs-toolbox', (SELECT COALESCE(MAX(rev), 0) + 1 FROM change_sets), 'planner', 'test', 1, 'toolbox seed')`,
    )
    .run([]);
  const node = (id: string, kind: string, title: string, text: string, fields: Record<string, unknown>) => {
    db.writer
      .prepare(
        `INSERT OR REPLACE INTO nodes(id, kind, version, content_hash, title, text, fields, status, change_set, created_rev, updated_rev)
         VALUES (?, ?, 1, ?, ?, ?, ?, 'active', 'cs-toolbox', 1, 1)`,
      )
      .run([id, kind, `hash-${id}`, title, text, JSON.stringify(fields)]);
  };
  node("req-1", "spec_item", "Greets a name", "When greet is called it returns the greeting", { feature: "feat-1" });
  node("rule-1", "rule", "Always greet", "Greet every caller", { feature: "feat-1" });
  node(TASK, "task", "Greet", "Greet", { feature: "feat-1", write_scope: ["src/**"], band: "wave1" });
  node("chk-sealed-1", "check", "Sealed check", "must stay invisible", { sealed: true, feature: "feat-1" });
  node("chk-held-1", "check", "Held back check", "must stay invisible too", {
    visibility: "held_back",
    feature: "feat-1",
  });
  db.writer
    .prepare(
      `INSERT OR REPLACE INTO task_runtime(task, feature, state, level, epoch, submission_pending, updated_rev)
       VALUES (?, 'feat-1', 'CODING', 'L1', ?, 0, 1)`,
    )
    .run([TASK, EPOCH]);
  db.writer
    .prepare(
      `INSERT OR REPLACE INTO attempts(id, task, n, epoch, brief_version, runtime, model, connection, worktree_slot, base_commit, state, started_at)
       VALUES (?, ?, 1, ?, 1, 'opencode', 'default', 'vault', ?, ?, 'running', 1)`,
    )
      .run([ATTEMPT, TASK, EPOCH, "wt-toolbox", "0".repeat(40)]);
  db.writer
    .prepare(
      `INSERT OR REPLACE INTO attempts(id, task, n, epoch, brief_version, runtime, model, connection, worktree_slot, base_commit, state, started_at)
       VALUES (?, ?, 2, ?, 1, 'opencode', 'default', 'vault', ?, ?, 'running', 1)`,
    )
    .run([ATTEMPT_B, TASK, EPOCH, "wt-toolbox-b", "0".repeat(40)]);
}

interface McpToolText {
  readonly text: string;
  readonly isError: boolean;
}

/** Speaks streamable HTTP to the leased AttemptMcpServer. The assertion reads this response, not a local flag. */
async function openMcpSession(url: string, bearerToken: string): Promise<{
  callTool(name: string, args: Record<string, unknown>): Promise<McpToolText>;
}> {
  let sessionId: string | undefined;
  let rpcId = 0;
  const post = async (method: string, params: unknown, notification = false): Promise<unknown> => {
    const headers: Record<string, string> = {
      authorization: `Bearer ${bearerToken}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    };
    if (sessionId !== undefined) headers["mcp-session-id"] = sessionId;
    const body = notification
      ? { jsonrpc: "2.0", method, params }
      : { jsonrpc: "2.0", id: (rpcId += 1), method, params };
    const response = await fetch(url, { method: "POST", headers, body: JSON.stringify(body) });
    const assigned = response.headers.get("mcp-session-id");
    if (assigned) sessionId = assigned;
    const raw = await response.text();
    if (!response.ok) throw new Error(`MCP ${method} returned HTTP ${response.status}: ${raw.slice(0, 400)}`);
    if (notification || raw.trim().length === 0) return undefined;
    return parseMcpMessage(raw);
  };
  await post("initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "ef-toolbox-ownership", version: "0.0.0" },
  });
  await post("notifications/initialized", {}, true);
  return {
    async callTool(name, args) {
      const message = (await post("tools/call", { name, arguments: args })) as {
        result?: { content?: Array<{ type?: string; text?: string }>; isError?: boolean };
        error?: { message?: string };
      };
      if (message.error) throw new Error(message.error.message ?? "MCP tools/call failed");
      const text = message.result?.content?.find((part) => part.type === "text")?.text ?? "";
      return { text, isError: message.result?.isError === true };
    },
  };
}

function parseMcpMessage(raw: string): unknown {
  const trimmed = raw.trim();
  if (trimmed.startsWith("{")) return JSON.parse(trimmed) as unknown;
  const payloads = trimmed
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice("data:".length).trim())
    .filter((line) => line.length > 0 && line !== "[DONE]");
  const last = payloads.at(-1);
  if (last === undefined) throw new Error(`MCP response had no JSON body: ${trimmed.slice(0, 400)}`);
  return JSON.parse(last) as unknown;
}

async function withTwoAttempts(
  label: string,
  run: (input: {
    artifacts: LocalArtifactManager;
    leaseA: Awaited<ReturnType<typeof runtimeAcp.openAttemptMcpLease>>;
    leaseB: Awaited<ReturnType<typeof runtimeAcp.openAttemptMcpLease>>;
  }) => Promise<void>,
): Promise<void> {
  const dir = tempProfile(label);
  cleanup.push(dir);
  const opened = openHarnessDatabases(globalDatabasePath(dir), stateDatabasePath(dir), "0.1.0-test");
  const worktree = path.join(dir, "wt");
  fs.mkdirSync(worktree, { recursive: true });
  const artifacts = new LocalArtifactManager(path.join(dir, "artifacts"));
  const engine = commandEngine(artifacts, path.join(dir, "artifacts"));
  const leases: Array<Awaited<ReturnType<typeof runtimeAcp.openAttemptMcpLease>>> = [];
  try {
    seedAttempt(opened.project);
    const toolbox = (attemptId: string) =>
      createAttemptToolbox({
        stateDb: opened.project,
        projectId: PROJECT,
        taskId: TASK,
        attemptId,
        epoch: EPOCH,
        worktreePath: worktree,
        engine,
        artifacts,
        unsandboxedOptIn: true,
      });
    const open = (attemptId: string) =>
      runtimeAcp.openAttemptMcpLease({
        projectId: PROJECT,
        taskId: TASK,
        attemptId,
        epoch: EPOCH,
        worktreePath: worktree,
        baseCommit: "0".repeat(40),
        goal: "Prove artifact ownership",
        writeScope: ["src/greeter.ts"],
        tools: ["kb.get", "kb.search", "harness.run", "harness.read_result"],
        dependencies: toolbox(attemptId),
      });
    const leaseA = await open(ATTEMPT);
    const leaseB = await open(ATTEMPT_B);
    leases.push(leaseA, leaseB);
    await run({ artifacts, leaseA, leaseB });
  } finally {
    await Promise.all(leases.map((lease) => lease.close()));
    engine.close();
    opened.project.close();
    opened.broker.close();
    opened.telemetry.close();
  }
}

describe("attempt toolbox", () => {
  it("serves kb.get and kb.search from state.db while hiding sealed nodes", async () => {
    const dir = tempProfile("ef-toolbox-");
    cleanup.push(dir);
    const opened = openHarnessDatabases(globalDatabasePath(dir), stateDatabasePath(dir), "0.1.0-test");
    const worktree = path.join(dir, "wt");
    fs.mkdirSync(worktree, { recursive: true });
    const artifacts = new LocalArtifactManager(path.join(dir, "artifacts"));
    const engine = commandEngine(artifacts, path.join(dir, "artifacts"));
    try {
      seedAttempt(opened.project);
      const toolbox = createAttemptToolbox({
        stateDb: opened.project,
        projectId: PROJECT,
        taskId: TASK,
        attemptId: ATTEMPT,
        epoch: EPOCH,
        worktreePath: worktree,
        engine,
        artifacts,
        unsandboxedOptIn: true,
      });

      const node = await toolbox.knowledge.get({ id: "req-1", latest: true });
      expect(node?.text).toBe("When greet is called it returns the greeting");
      const hits = await toolbox.knowledge.search({ query: "greeting" });
      expect(hits.map((hit) => hit.id)).toEqual(["req-1"]);
      expect(await toolbox.knowledge.get({ id: "chk-sealed-1", latest: true })).toBeNull();
      expect(await toolbox.knowledge.get({ id: "chk-held-1", latest: true })).toBeNull();
      const rules = await toolbox.knowledge.listRulesForTags?.({ tags: [] });
      expect(rules).toEqual([{ id: "rule-1", title: "Always greet" }]);

      await expect(
        toolbox.epoch.assertCurrentEpoch({ projectId: PROJECT, taskId: TASK, attemptId: ATTEMPT, epoch: EPOCH }),
      ).resolves.toBeUndefined();
      await expect(
        toolbox.epoch.assertCurrentEpoch({ projectId: PROJECT, taskId: TASK, attemptId: ATTEMPT, epoch: EPOCH - 1 }),
      ).rejects.toThrow(/MCP_ERROR_LEASE_FENCED/);
    } finally {
      engine.close();
      opened.project.close();
      opened.broker.close();
      opened.telemetry.close();
    }
  });

  it("fences a lease whose attempt is no longer running", async () => {
    const dir = tempProfile("ef-toolbox-fence-");
    cleanup.push(dir);
    const opened = openHarnessDatabases(globalDatabasePath(dir), stateDatabasePath(dir), "0.1.0-test");
    const worktree = path.join(dir, "wt");
    fs.mkdirSync(worktree, { recursive: true });
    const artifacts = new LocalArtifactManager(path.join(dir, "artifacts"));
    const engine = commandEngine(artifacts, path.join(dir, "artifacts"));
    try {
      seedAttempt(opened.project);
      opened.project.writer.prepare("UPDATE attempts SET state = 'accepted' WHERE id = ?").run([ATTEMPT]);
      const toolbox = createAttemptToolbox({
        stateDb: opened.project,
        projectId: PROJECT,
        taskId: TASK,
        attemptId: ATTEMPT,
        epoch: EPOCH,
        worktreePath: worktree,
        engine,
        artifacts,
        unsandboxedOptIn: true,
      });
      await expect(
        toolbox.epoch.assertCurrentEpoch({ projectId: PROJECT, taskId: TASK, attemptId: ATTEMPT, epoch: EPOCH }),
      ).rejects.toThrow(/MCP_ERROR_LEASE_FENCED/);
    } finally {
      engine.close();
      opened.project.close();
      opened.broker.close();
      opened.telemetry.close();
    }
  });

  it("hides sealed checks from kb.* even when they would fill the search page", async () => {
    const dir = tempProfile("ef-toolbox-sealed-");
    cleanup.push(dir);
    const opened = openHarnessDatabases(globalDatabasePath(dir), stateDatabasePath(dir), "0.1.0-test");
    const worktree = path.join(dir, "wt");
    fs.mkdirSync(worktree, { recursive: true });
    const artifacts = new LocalArtifactManager(path.join(dir, "artifacts"));
    const engine = commandEngine(artifacts, path.join(dir, "artifacts"));
    try {
      const featureDb = FeaturePlanDatabase.fromState(opened.project);
      featureDb.transaction(() => {
        featureDb.upsertNode({
          id: "req-secret",
          kind: "spec_item",
          title: "Secret requirement",
          text: "secret-needle visible requirement",
          fields: { feature: "feat-1" },
          featureId: "feat-1",
        });
        for (let i = 0; i < 11; i += 1) {
          featureDb.upsertNode({
            id: `chk-sealed-${i}`,
            kind: "check",
            title: "Sealed check",
            text: "secret-needle sealed",
            fields: { visibility: "held_back", sealed: true, feature: "feat-1" },
            featureId: "feat-1",
          });
        }
        featureDb.upsertNode({
          id: "chk-hidden",
          kind: "check",
          title: "Hidden check",
          text: "secret-needle hidden",
          fields: { hidden_check: true, feature: "feat-1" },
          featureId: "feat-1",
        });
        featureDb.upsertNode({
          id: "chk-oracle",
          kind: "check",
          title: "Oracle check",
          text: "secret-needle oracle",
          fields: { visibility: "oracle_only", feature: "feat-1" },
          featureId: "feat-1",
        });
      });

      // The attempt/task rows are seeded after the planner commit: `seedAttempt` allocates its own
      // change-set revision, and doing it first collides with the planner's cached revision.
      seedAttempt(opened.project);

      const toolbox = createAttemptToolbox({
        stateDb: opened.project,
        projectId: PROJECT,
        taskId: TASK,
        attemptId: ATTEMPT,
        epoch: EPOCH,
        worktreePath: worktree,
        engine,
        artifacts,
        unsandboxedOptIn: true,
      });

      for (let i = 0; i < 11; i += 1) {
        expect(await toolbox.knowledge.get({ id: `chk-sealed-${i}`, latest: true })).toBeNull();
      }
      expect(await toolbox.knowledge.get({ id: "chk-hidden", latest: true })).toBeNull();
      expect(await toolbox.knowledge.get({ id: "chk-oracle", latest: true })).toBeNull();

      // 13 concealed rows also match the needle: a page of 10 must still surface the visible node.
      const hits = await toolbox.knowledge.search({ query: "secret-needle" });
      expect(hits.map((hit) => hit.id)).toEqual(["req-secret"]);
    } finally {
      engine.close();
      opened.project.close();
      opened.broker.close();
      opened.telemetry.close();
    }
  });

  it("runs harness.run in the worktree and reads the artifact back", async () => {
    const dir = tempProfile("ef-toolbox-run-");
    cleanup.push(dir);
    const opened = openHarnessDatabases(globalDatabasePath(dir), stateDatabasePath(dir), "0.1.0-test");
    const worktree = path.join(dir, "wt");
    fs.mkdirSync(worktree, { recursive: true });
    const artifacts = new LocalArtifactManager(path.join(dir, "artifacts"));
    const engine = commandEngine(artifacts, path.join(dir, "artifacts"));
    try {
      seedAttempt(opened.project);
      const toolbox = createAttemptToolbox({
        stateDb: opened.project,
        projectId: PROJECT,
        taskId: TASK,
        attemptId: ATTEMPT,
        epoch: EPOCH,
        worktreePath: worktree,
        engine,
        artifacts,
        unsandboxedOptIn: true,
      });
      const server = {
        callTool: async (name: string, args: unknown): Promise<unknown> => {
          if (name === "harness.run") {
            return toolbox.runner.run({
              command: String((args as { command?: unknown }).command ?? ""),
              projectId: PROJECT,
              taskId: TASK,
              attemptId: ATTEMPT,
              epoch: EPOCH,
            });
          }
          if (name === "harness.read_result") {
            return toolbox.artifacts.readResult({
              artifactId: String((args as { artifactId?: unknown }).artifactId ?? ""),
              projectId: PROJECT,
            });
          }
          if (name === "kb.get") {
            return toolbox.knowledge.get({ id: String((args as { id?: unknown }).id ?? ""), latest: true });
          }
          throw new Error(`Tool ${name} is not available on this attempt`);
        },
      };

      const run = (await server.callTool("harness.run", {
        command: `${JSON.stringify(process.execPath)} -e "console.log('toolbox-marker-42')"`,
      })) as { exitCode: number; artifactId?: string; summary: string };
      expect(run.exitCode).toBe(0);
      expect(run.artifactId).toBeTruthy();

      const read = (await server.callTool("harness.read_result", { artifactId: run.artifactId })) as {
        content: string;
      } | null;
      expect(read?.content).toContain("toolbox-marker-42");

      const kb = (await server.callTool("kb.get", { id: "req-1" })) as { text?: string } | null;
      expect(kb?.text).toContain("greeting");

      // An unleased tool is refused by the lease check, never by a TypeError inside a port.
      await expect(server.callTool("harness.ask_owner", { question: "hi" })).rejects.toThrow(/not available/i);
      // Untouched ports stay callable, so a mis-routed call degrades to null instead of throwing.
      const idlePort = (toolbox as unknown as { startService: () => Promise<unknown> }).startService;
      expect(await idlePort()).toBeNull();
    } finally {
      engine.close();
      opened.project.close();
      opened.broker.close();
      opened.telemetry.close();
    }
  });

  it("refuses another attempt's artifact through the leased read_result tool", async () => {
    await withTwoAttempts("ef-toolbox-foreign-", async ({ leaseA, leaseB }) => {
      const sessionA = await openMcpSession(leaseA.url, leaseA.bearerToken);
      const sessionB = await openMcpSession(leaseB.url, leaseB.bearerToken);
      const ran = JSON.parse(
        (await sessionA.callTool("harness.run", {
          command: `${JSON.stringify(process.execPath)} -e "console.log('owned-by-a')"`,
        })).text,
      ) as { exitCode: number; artifactId?: string };
      expect(ran.exitCode).toBe(0);
      expect(ran.artifactId).toBeTruthy();
      const foreign = await sessionB.callTool("harness.read_result", { artifactId: ran.artifactId });
      expect(foreign.text).toBe('{"error":"UndeclaredDependency"}');
    });
  });

  it("returns the artifact body when the same attempt reads what it produced", async () => {
    await withTwoAttempts("ef-toolbox-own-", async ({ leaseB }) => {
      const sessionB = await openMcpSession(leaseB.url, leaseB.bearerToken);
      const ran = JSON.parse(
        (await sessionB.callTool("harness.run", {
          command: `${JSON.stringify(process.execPath)} -e "console.log('owned-by-b')"`,
        })).text,
      ) as { exitCode: number; artifactId?: string };
      expect(ran.exitCode).toBe(0);
      const own = await sessionB.callTool("harness.read_result", { artifactId: ran.artifactId });
      const match = /^<data source="[^"]*" trust="untrusted">([\s\S]*)<\/data>$/.exec(own.text);
      expect(match).not.toBeNull();
      const body = JSON.parse(match?.[1] ?? "{}") as { content?: string };
      expect(body.content).toContain("owned-by-b");
    });
  });
});
