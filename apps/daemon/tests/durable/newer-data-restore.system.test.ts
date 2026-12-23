// covers: AREA-DURABLE — a project written by a newer EF can be taken back to a copy this EF reads, keeping the newer files (S11)
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { resolveProjectPaths } from "@ef-harness/db";
import { tempDir, uniquePipe } from "@ef-harness/test-kit/temp.js";
import { HarnessDaemon } from "../../src/bootstrap/daemon-server.js";
import { FrameCodec } from "../../src/bootstrap/frame-codec.js";
import { sessionTokenPath } from "../../src/bootstrap/paths.js";
import { readSessionToken } from "../../src/bootstrap/session-token.js";


interface Reply {
  readonly id: number;
  readonly result?: { readonly [key: string]: unknown; readonly project?: { readonly projectId?: unknown }; readonly versions?: readonly { readonly id: string }[]; readonly keptIn?: unknown };
  readonly error?: { readonly message: string };
}

async function running(profileDir: string) {
  const pipePath = uniquePipe("ef-newer");
  const daemon = new HarnessDaemon({
    profileDir,
    pipePath,
    daemonVersion: "test",
    sandboxTier: "off",
    idleMs: 60_000,
    handshakeMs: 5_000,
    simTask: false,
    simStepMs: 1,
    diffNote: "",
    largeDiffBytes: 1,
    probeOnStartup: false,
  });
  await daemon.start();
  const socket = net.connect(pipePath);
  const codec = new FrameCodec();
  const replies: Reply[] = [];
  socket.on("data", (chunk: Buffer) => {
    for (const frame of codec.push(chunk)) replies.push(JSON.parse(Buffer.from(frame.payload).toString("utf8")) as Reply);
  });
  let next = 0;
  const call = async (method: string, params: Record<string, unknown>): Promise<Reply> => {
    const id = (next += 1);
    socket.write(FrameCodec.encodeJson(Buffer.from(JSON.stringify({ jsonrpc: "2.0", id, method, op_id: `op-${profileDir.length}-${pipePath}-${id}`, params }))));
    for (let tries = 0; tries < 600; tries += 1) {
      const hit = replies.find((item) => item.id === id);
      if (hit) return hit;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`no reply to ${method}`);
  };
  await call("session.hello", { token: readSessionToken(sessionTokenPath(profileDir)), protocol: "1.1" });
  return {
    call,
    async stop() {
      socket.destroy();
      await daemon.shutdown("test");
    },
  };
}

function sql(file: string, statement: string): Record<string, unknown> | undefined {
  const db = new DatabaseSync(file);
  try {
    return db.prepare(statement).get() as Record<string, unknown> | undefined;
  } finally {
    db.close();
  }
}

describe("data from a newer EF", () => {
  it("offers only readable copies, keeps the newer files, and opens the project again", async () => {
    const profileDir = tempDir("ef-newer-profile");
    const workspaceDir = tempDir("ef-newer-app");
    const first = await running(profileDir);
    const created = await first.call("project.create", { workspaceDir, title: "Shop" });
    expect(created.error).toBeUndefined();
    const projectId = String(created.result?.project?.projectId);
    await first.stop();

    const { databasePath, backupDirectory } = resolveProjectPaths(projectId, profileDir);
    fs.mkdirSync(backupDirectory, { recursive: true });
    const version = Number(sql(databasePath, "PRAGMA user_version")?.user_version);
    const good = "pre-migration-v1-to-v2-1700000000000.db";
    sql(databasePath, `VACUUM INTO '${path.join(backupDirectory, good).replaceAll("'", "''")}'`);
    const tooNew = path.join(backupDirectory, "before-2030-01-01T00-00-00-000Z-build.db");
    fs.copyFileSync(path.join(backupDirectory, good), tooNew);
    sql(tooNew, `PRAGMA user_version = ${version + 50}`);
    sql(databasePath, "CREATE TABLE from_the_future (x)");
    sql(databasePath, `PRAGMA user_version = ${version + 50}`);

    const second = await running(profileDir);
    try {
      const refused = await second.call("project.open", { workspaceDir });
      expect(refused.error?.message).toContain("newer EF");
      const offer = await second.call("backups.newer", {});
      expect(offer.result).toMatchObject({ newer: true, target: projectId });
      const offered = offer.result?.versions?.map((item) => item.id);
      expect(offered).toContain(good);
      expect(offered).not.toContain(path.basename(tooNew));
      const done = await second.call("backups.restoreNewer", { target: projectId, id: good });
      expect(done.error).toBeUndefined();
      const kept = path.join(String(done.result?.keptIn), path.basename(databasePath));
      expect(sql(kept, "PRAGMA user_version")?.user_version).toBe(version + 50);
      expect(sql(kept, "SELECT name FROM sqlite_master WHERE name = 'from_the_future'")).toBeDefined();
      expect((await second.call("project.open", { workspaceDir })).error).toBeUndefined();
      expect((await second.call("backups.newer", {})).result).toMatchObject({ newer: false });
      expect((await second.call("backups.restoreNewer", { target: projectId, id: good })).error).toBeDefined();
    } finally {
      await second.stop();
    }
  }, 180_000);
});
