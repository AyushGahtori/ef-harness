// covers: AREA-DB — taskkill during writes does not corrupt a WAL database
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { GlobalBrokerDb } from "@ef-harness/db";

function integrity(filePath: string): string {
  const db = new DatabaseSync(filePath, { readOnly: true });
  try {
    const row = db.prepare("PRAGMA integrity_check").get() as { integrity_check?: string } | undefined;
    return row?.integrity_check ?? "";
  } finally {
    db.close();
  }
}

describe("crash safety", () => {
  it("keeps global.db valid across 20 forced kills while it is being written", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-crash-"));
    const broker = GlobalBrokerDb.open({ root });
    const settings = broker.connectionSettings();
    expect(settings.journalMode).toBe("wal");
    expect(settings.synchronous).toBe("full");
    const dbPath = broker.filePath;
    broker.close();

    const setup = new DatabaseSync(dbPath);
    setup.exec("CREATE TABLE IF NOT EXISTS ticks (n INTEGER)");
    setup.close();

    const script = [
      "import { DatabaseSync } from 'node:sqlite';",
      "const db = new DatabaseSync(process.argv[1]);",
      "db.exec('PRAGMA journal_mode=WAL');",
      "db.exec('PRAGMA synchronous=FULL');",
      "const insert = db.prepare('INSERT INTO ticks(n) VALUES (?)');",
      "for (let n = 0; n < 1000000; n += 1) insert.run(n);",
    ].join("\n");

    try {
      for (let attempt = 0; attempt < 20; attempt += 1) {
        const child = spawn(process.execPath, ["--input-type=module", "-e", script, dbPath], {
          stdio: "ignore",
          windowsHide: true,
        });
        const pid = child.pid;
        expect(pid).toBeTypeOf("number");
        await new Promise((resolve) => setTimeout(resolve, 40));
        if (process.platform === "win32") {
          const killed = spawnSync("taskkill.exe", ["/F", "/PID", String(pid)], { windowsHide: true });
          expect(killed.status === 0 || killed.status === 128).toBe(true);
        } else {
          child.kill("SIGKILL");
        }
        await new Promise<void>((resolve) => {
          if (child.exitCode !== null || child.signalCode !== null) resolve();
          else child.once("exit", () => resolve());
        });
        expect(integrity(dbPath)).toBe("ok");
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);
});
