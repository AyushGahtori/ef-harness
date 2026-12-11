// covers: AREA-DB — a writer killed hard (taskkill /F) in the middle of its writes, 20 times in a row, leaves global.db with integrity_check ok and a fresh broker reopens it without repair
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { GlobalBrokerDb } from "../../src/auxiliary-dbs/index.js";

const FIXTURE = fileURLToPath(new URL("./fixtures/kill-writer.mjs", import.meta.url));
const KILLS = 20;
const dirs: string[] = [];
const children: ChildProcess[] = [];

afterEach(async () => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
});

function exited(child: ChildProcess): Promise<void> {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve();
    child.once("exit", () => resolve());
  });
}

function killHard(child: ChildProcess): void {
  if (process.platform === "win32") {
    // taskkill /F with /T ends the child and anything it started: no graceful close, the same as a crash.
    execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
  } else {
    child.kill("SIGKILL");
  }
}

async function waitForFile(file: string, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (fs.existsSync(file) && fs.statSync(file).size > 0) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
}

function integrityOf(file: string): string {
  const db = new DatabaseSync(file);
  try {
    const row = db.prepare("PRAGMA integrity_check").get() as { integrity_check: string };
    return row.integrity_check;
  } finally {
    db.close();
  }
}

describe("a killed writer never leaves global.db broken", () => {
  it(`${KILLS} hard kills during writes: integrity_check is ok after each, and the broker reopens without a repair`, async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-kill-integrity-"));
    dirs.push(root);
    const globalDb = path.join(root, "global.db");
    const rng = (min: number, max: number): number => min + Math.floor(Math.random() * (max - min));

    for (let kill = 1; kill <= KILLS; kill += 1) {
      const child = spawn(process.execPath, [FIXTURE, root], { stdio: "ignore", windowsHide: true });
      children.push(child);
      expect(await waitForFile(globalDb, 60_000), `kill ${kill}: the writer never created global.db`).toBe(true);
      // Let it write for a random moment, so the kill lands in different places: mid-transaction, between commits, in WAL.
      await new Promise((resolve) => setTimeout(resolve, rng(40, 200)));
      killHard(child);
      await exited(child);

      expect(integrityOf(globalDb), `kill ${kill}: integrity_check after the kill`).toBe("ok");

      // A fresh broker must take over the stale lock and open the database as it is: no restore, no repair.
      const reopened = GlobalBrokerDb.open({
        root,
        identity: { pid: process.pid, processStartTime: 1, hostname: "kill-integrity-reopen" },
        now: () => Date.now(),
      });
      try {
        expect(reopened.startupNotice, `kill ${kill}: the broker had to repair global.db`).toBeNull();
      } finally {
        reopened.close();
      }
      expect(integrityOf(globalDb), `kill ${kill}: integrity_check after the reopen`).toBe("ok");
    }
  }, 600_000);
});
