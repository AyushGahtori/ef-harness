// covers: AREA-PLUGIN — continuity against a real daemon process: project state is read back by the plugin
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { NamedPipeClient } from "@ef-harness/ipc";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { builtDaemonPresent, startRealDaemon, until, type RealDaemon } from "./support/live.js";

describe("Fusion Phase 6 & M3 continuity against real harnessd", () => {
  let daemon: RealDaemon;
  let client: NamedPipeClient;
  let workspaceDir: string;
  let projectId: string;
  let stateDbPath: string;

  beforeAll(async () => {
    if (!builtDaemonPresent()) throw new Error("the daemon is not built: run pnpm build, then pnpm --filter @ef-harness/opencode-plugin build");
    daemon = await startRealDaemon({ sim: false, timeoutMs: 240_000, vaultDouble: true });
    workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-continuity-ws-"));
    client = new NamedPipeClient({
      pipePath: daemon.pipePath,
      tokenPath: daemon.tokenPath,
      clientName: "continuity-live",
      opIdInParams: true,
      // The provider is real and the key is not: where it cannot be reached, one step is tried three times (~45 s).
      requestTimeoutMs: 120_000,
    });
    await client.start();
    const created = (await client.request("project.create", { workspaceDir, title: "Continuity Live" })) as {
      project: { projectId: string };
    };
    projectId = created.project.projectId;
    stateDbPath = path.join(daemon.profileDir, "projects", projectId, "state.db");
    // chat.send needs a stored provider key on a real harnessd (no in-process gateway override here).
    await client.request("connections.saveKey", {
      projectId,
      label: "continuity release",
      rawKey: ["sk-", "test", "-loopback-0001"].join(""),
      provider: "deepseek",
    });
  }, 260_000);

  afterAll(async () => {
    await client?.close();
    await daemon?.stop();
    if (workspaceDir) fs.rmSync(workspaceDir, { recursive: true, force: true });
  });

  it("supports cross-process resumeFrom offset on chat.send without duplicate turns", async () => {
    const opId = `op-resume-${Date.now()}`;
    const first = (await client.request(
      "chat.send",
      {
        text: "Build a task tracker",
        target: null,
        clauses: [],
        workItemId: "WI-THREAD-1",
      },
      opId,
    )) as {
      turnId: string;
      reply: string | null;
      workItemId?: string;
      messages?: Array<{ role: string; text: string }>;
    };

    expect(typeof first.turnId).toBe("string");
    const assistantMsg = [...(first.messages ?? [])].reverse().find((m) => m.role === "assistant")?.text ?? "";
    const fullReply = typeof first.reply === "string" && first.reply.length > 0 ? first.reply : assistantMsg;
    expect(fullReply.length).toBeGreaterThan(5);
    expect(first.workItemId).toBe("WI-THREAD-1");

    const offset = 10;
    const resumed = (await client.request(
      "chat.send",
      {
        text: "Build a task tracker",
        target: null,
        clauses: [],
        workItemId: "WI-THREAD-1",
        resumeFrom: { turnId: first.turnId, offset },
      },
      opId,
    )) as { turnId: string; reply: string; resumedFromOffset: number; fullLength: number; replayed?: boolean };

    expect(resumed.replayed).toBe(true);
    expect(resumed.turnId).toBe(first.turnId);
    expect(resumed.resumedFromOffset).toBe(offset);
    expect(resumed.fullLength).toBeGreaterThan(offset);
    expect(resumed.reply.length).toBe(resumed.fullLength - offset);

    // Verify real state.db has no duplicate assistant rows for opId
    const stateDb = new DatabaseSync(stateDbPath, { readOnly: true });
    try {
      const rows = stateDb.prepare("SELECT id, role, text FROM chat_turns WHERE op_id = ?").all(opId) as {
        id: string;
        role: string;
        text: string;
      }[];
      const assistants = rows.filter((r) => r.role === "assistant");
      expect(assistants).toHaveLength(1);
      expect(resumed.reply).toBe(assistants[0]!.text.slice(offset));
    } finally {
      stateDb.close();
    }
  });

  it("supports multiple EF threads per project via ef_links, export/import, archive, and delete", async () => {
    await client.request("links.put", {
      opencodeProjectId: "oc-proj-live",
      opencodeSessionId: "ses-thread-1",
      efProjectId: projectId,
      workItemId: "WI-1",
      role: "thread",
    });
    await client.request("links.put", {
      opencodeProjectId: "oc-proj-live",
      opencodeSessionId: "ses-thread-2",
      efProjectId: projectId,
      workItemId: "WI-2",
      role: "thread",
    });

    const links = (await client.request("links.get", { efProjectId: projectId })) as {
      links: Array<{ opencodeSessionId: string; workItemId: string | null }>;
    };
    expect(links.links.map((l) => l.workItemId)).toEqual(expect.arrayContaining(["WI-1", "WI-2"]));

    // Export & delete & import restores links
    const exported = (await client.request("portability.export", { projectId })) as Record<string, unknown>;
    const deleted = (await client.request("links.delete", { opencodeSessionId: "ses-thread-2" })) as { deleted: number };
    expect(deleted.deleted).toBe(1);
    expect(fs.existsSync(stateDbPath)).toBe(true);

    const imported = (await client.request("portability.import", { workspaceDir, bundle: exported })) as {
      projectId: string;
      restoredLinks: number;
    };
    expect(imported.restoredLinks).toBeGreaterThanOrEqual(2);

    // Archive and unarchive
    const archived = (await client.request("project.archive", { projectId })) as { archived: boolean };
    expect(archived.archived).toBe(true);
    const unarchived = (await client.request("project.unarchive", { projectId })) as { archived: boolean };
    expect(unarchived.archived).toBe(false);
  });

  it("creates a verified daily SQLite backup of global.db on daemon startup", async () => {
    const backupsDir = path.join(daemon.profileDir, "backups", "global");
    const file = await until(
      "daily global.db backup",
      () => {
        if (!fs.existsSync(backupsDir)) return undefined;
        return fs.readdirSync(backupsDir).find((name) => name.startsWith("daily-global-") && name.endsWith(".db"));
      },
      10_000,
    );
    const backupDb = new DatabaseSync(path.join(backupsDir, file), { readOnly: true });
    try {
      const check = backupDb.prepare("PRAGMA quick_check").get() as { quick_check?: string };
      expect(check.quick_check).toBe("ok");
    } finally {
      backupDb.close();
    }
  });
});
