// covers: AREA-DB — secret purge over swarm_events
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { splitSearchText } from "@ef-harness/shared-contracts";
import { STATE_V8_SQL } from "../../src/migrations/swarm-events.js";
import { computeNodeContentHash } from "../../src/secret-purge/canonical.js";
import { secretVariants } from "../../src/secret-purge/redact.js";
import { rewriteDatabaseSecret } from "../../src/secret-purge/rewrite-database.js";

/**
 * The secret purge covers the Reef swarm log: a secret in a swarm event payload is found by the scan and erased
 * by the rewrite, the payload stays valid JSON, and the append-only guards are back in place afterwards.
 */
const SECRET = ["sk", "_live_", "swarm_canary_5544332211"].join("");
const PLACEHOLDER = "[REDACTED:SECRET]";
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function readStateSchema(): string {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
  return fs.readFileSync(path.join(repoRoot, "schema", "state.sql"), "utf8");
}

function openState(withSwarm: boolean): DatabaseSync {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-purge-"));
  roots.push(root);
  const db = new DatabaseSync(path.join(root, "state.sqlite"));
  db.exec("PRAGMA foreign_keys = ON");
  db.function("ef_search_text", { deterministic: true }, (value) => splitSearchText(value));
  db.exec(readStateSchema());
  if (withSwarm) db.exec(STATE_V8_SQL);
  return db;
}

function insertSwarm(db: DatabaseSync, seq: number, payload: unknown): void {
  db.prepare("INSERT INTO swarm_events (project_id, seq, t, at, payload_json, appended_at) VALUES ('P1', ?, 'task.failed', 1, ?, 1)").run(
    seq,
    JSON.stringify(payload),
  );
}

const scan = { variants: secretVariants(SECRET), placeholder: PLACEHOLDER, hashContent: computeNodeContentHash };

describe("secret purge over swarm_events", () => {
  it("erases the secret from a swarm payload, keeps it valid JSON, and restores the append-only guards", () => {
    const db = openState(true);
    insertSwarm(db, 1, { t: "task.failed", at: 1, id: "build:t1", taskId: "t1", error: `auth failed with ${SECRET}`, retrying: false });
    insertSwarm(db, 2, { t: "task.failed", at: 2, id: "build:t1", taskId: "t1", error: "clean", retrying: false });

    const result = rewriteDatabaseSecret(db, scan);

    expect(result.counts["swarm_events"]).toBe(1);
    const row = db.prepare("SELECT payload_json FROM swarm_events WHERE seq = 1").get() as { payload_json: string };
    expect(row.payload_json).not.toContain(SECRET);
    expect(row.payload_json).toContain(PLACEHOLDER);
    expect(JSON.parse(row.payload_json)).toMatchObject({ t: "task.failed", taskId: "t1", retrying: false });
    const clean = db.prepare("SELECT payload_json FROM swarm_events WHERE seq = 2").get() as { payload_json: string };
    expect(clean.payload_json).toContain("clean");

    expect(() => db.prepare("UPDATE swarm_events SET appended_at = 9 WHERE seq = 2").run()).toThrow(/append-only/);
    expect(() => db.prepare("DELETE FROM swarm_events WHERE seq = 2").run()).toThrow(/append-only/);
    db.close();
  });

  it("does not fail on a state database opened before the swarm migration (no swarm_events table)", () => {
    const db = openState(false);
    const result = rewriteDatabaseSecret(db, scan);
    expect(result.counts["swarm_events"]).toBe(0);
    db.close();
  });
});
