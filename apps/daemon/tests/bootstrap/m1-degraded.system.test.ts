// covers: AREA-BOOT — a damaged m1 is healed when the healer can fix it, and a file it cannot fix still lets the daemon start
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openProjectStateDb } from "@ef-harness/db";
import { inProcessDaemon, type TestDaemon } from "@ef-harness/test-kit";
import { afterEach, describe, expect, it } from "vitest";
import { stateDatabasePath } from "../../src/bootstrap/paths.js";

const dirs: string[] = [];
const daemons: TestDaemon[] = [];

afterEach(async () => {
  for (const daemon of daemons.splice(0)) await daemon.close().catch(() => undefined);
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-m1-heal-"));
  dirs.push(dir);
  return dir;
}

function anyIndexRoot(file: string): { pageSize: number; rootpage: number } {
  const connection = new DatabaseSync(file);
  try {
    const pageSize = Number((connection.prepare("PRAGMA page_size").get() as { page_size: number }).page_size);
    const row = connection
      .prepare("SELECT rootpage AS rootpage FROM sqlite_master WHERE type = 'index' AND rootpage > 1 LIMIT 1")
      .get() as { rootpage: number } | undefined;
    if (row === undefined) throw new Error("no index b-tree to corrupt");
    return { pageSize, rootpage: row.rootpage };
  } finally {
    connection.close();
  }
}

function writePage(file: string, offset: number, bytes: Buffer): void {
  const fd = fs.openSync(file, "r+");
  try {
    fs.writeSync(fd, bytes, 0, bytes.length, offset);
  } finally {
    fs.closeSync(fd);
  }
}

function integrityOf(file: string): string {
  const connection = new DatabaseSync(file);
  try {
    return String((connection.prepare("PRAGMA integrity_check").get() as { integrity_check: string }).integrity_check);
  } finally {
    connection.close();
  }
}

describe("m1 heal at startup", () => {
  it("heals a stale index before open and does not report degraded", async () => {
    const profile = tempDir();
    const created = openProjectStateDb({ projectId: "m1", rootDir: profile });
    const databasePath = created.databasePath;
    const backups = created.backupDirectory;
    created.close();
    fs.mkdirSync(backups, { recursive: true });
    fs.copyFileSync(databasePath, path.join(backups, "daily-state-2026-12-10.db"));
    const { pageSize, rootpage } = anyIndexRoot(databasePath);
    writePage(databasePath, (rootpage - 1) * pageSize, Buffer.alloc(pageSize, 0xff));
    expect(integrityOf(databasePath)).not.toBe("ok");

    const daemon = await inProcessDaemon({ profileDir: profile, probeOnStartup: false, simTask: false, handshakeMs: 500 });
    daemons.push(daemon);
    await daemon.hello();
    const status = (await daemon.call("daemon.status", {})) as { m1Degraded?: string | null };
    expect(status.m1Degraded ?? null).toBeNull();
    expect(integrityOf(databasePath)).toBe("ok");
  });

  it("starts degraded when m1 cannot be repaired and still creates a project", async () => {
    const profile = tempDir();
    const databasePath = stateDatabasePath(profile);
    fs.mkdirSync(path.dirname(databasePath), { recursive: true });
    fs.writeFileSync(databasePath, Buffer.from("this is not a sqlite database"));
    const workspaceDir = path.join(profile, "workspaces", "demo");
    fs.mkdirSync(workspaceDir, { recursive: true });

    const daemon = await inProcessDaemon({ profileDir: profile, probeOnStartup: false, simTask: false, handshakeMs: 500 });
    daemons.push(daemon);
    await daemon.hello();
    const status = (await daemon.call("daemon.status", {})) as { m1Degraded?: string | null };
    expect(typeof status.m1Degraded).toBe("string");
    expect(status.m1Degraded).toContain("could not be repaired");
    const created = (await daemon.call("project.create", { workspaceDir, title: "Demo", workItemId: "WI-M1" })) as {
      project: { projectId: string };
    };
    expect(created.project.projectId.length).toBeGreaterThan(0);
  });
});
