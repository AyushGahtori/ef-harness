import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openHarnessDatabases } from "../../src/bootstrap/databases.js";
import { globalDatabasePath, stateDatabasePath } from "../../src/bootstrap/paths.js";
import {
  createWorkerKnowledge,
  fileWorkerNote,
  harnessToolSpec,
  listProjectAssumptions,
  recordDependencyRequest,
  recordWorkerAssumption,
} from "../../src/execution/worker-tools.js";

const dir = mkdtempSync(path.join(tmpdir(), "ef-worker-tools-"));
let opened: ReturnType<typeof openHarnessDatabases>;

beforeAll(() => {
  opened = openHarnessDatabases(globalDatabasePath(dir), stateDatabasePath(dir), "test");
  const db = opened.project;
  db.writer
    .prepare("INSERT INTO change_sets(id, rev, origin, author, created_at, summary) VALUES ('cs', 1, 'planner', 'planner', 1, 's')")
    .run([]);
  const node = (id: string, kind: string, title: string, body: string, fields: object) =>
    db.writer
      .prepare(
        `INSERT INTO nodes(id, kind, version, content_hash, title, text, fields, status, change_set, created_rev, updated_rev)
         VALUES (?, ?, 1, ?, ?, ?, ?, 'active', 'cs', 1, 1)`,
      )
      .run([id, kind, id, title, body, JSON.stringify(fields)]);
  node("REQ-1", "spec_item", "Password reset", "A reset link expires after one hour.", { feature: "F-Auth" });
  node(
    "DEC-DEL",
    "decision",
    "Soft delete archive retention",
    "Deleting a catalog product archives it with archived_at and keeps it restorable for 30 days.",
    { basis: "explicit", feature: "F-Catalog", secret_token: "hidden-val", retentionDays: 30 },
  );
  node(
    "CTR-PROD",
    "contract",
    "Product catalog HTTP contract",
    `POST /api/products creates a product in EUR cents.\n${"DETAIL ".repeat(800)}`,
    { feature: "F-Catalog", route: "/api/products", currency: "EUR" },
  );
  node("CHK-SEALED", "check", "Password reset oracle", "A reset link expires after one hour.", { visibility: "held_back", sealed: true });
  db.writer.prepare("INSERT INTO edges(src, type, dst, change_set, valid_from_rev) VALUES ('CHK-SEALED', 'verifies', 'REQ-1', 'cs', 1)").run([]);
  db.writer.prepare("INSERT INTO edges(src, type, dst, change_set, valid_from_rev) VALUES ('DEC-DEL', 'produces_contract', 'CTR-PROD', 'cs', 1)").run([]);
});

afterAll(() => {
  opened.broker.close();
  opened.project.close();
  opened.telemetry.close();
  opened.readers.closeAll();
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  } catch {
    // Windows can hold the SQLite files for a moment after close; the temp folder is disposable.
  }
});

const ids = (input: { id?: string; query?: string; kinds?: readonly string[]; toolName?: string }) =>
  createWorkerKnowledge(opened.project).lookup(input).map((r) => r.id);

describe("coding agent tools", () => {
  it("gives every harness and knowledge tool parameters the model can fill in", () => {
    for (const name of [
      "kb.search",
      "kb.get",
      "kb.neighbors",
      "kb.contract",
      "kb.why",
      "kb.code",
      "kb.get_decisions",
      "kb.get_contract",
      "kb.get_schema",
      "harness.ask_owner",
      "harness.record_assumption",
      "harness.request_dependency",
      "harness.flag_blocked",
      "harness.dispute_test",
      "harness.read_log",
    ]) {
      const spec = harnessToolSpec(name);
      expect(Object.keys(spec?.parameters.properties ?? {}), name).not.toHaveLength(0);
    }
  });

  it("finds a record when the agent words the question differently or uses camelCase", () => {
    expect(ids({ query: "how long until the password link stops working" })).toContain("REQ-1");
    expect(ids({ query: "softDeleteArchive" })).toContain("DEC-DEL");
  });

  it("expands 1-hop typed edges, redacts secret fields, and paginates long text", () => {
    const hits = createWorkerKnowledge(opened.project).lookup({
      query: "archive retention",
      kinds: ["decision"],
      maxChars: 500,
    });
    expect(hits.map((h) => h.id)).toEqual(expect.arrayContaining(["DEC-DEL", "CTR-PROD"]));
    const dec = hits.find((h) => h.id === "DEC-DEL");
    expect(dec?.fields).toMatchObject({ retentionDays: 30 });
    expect(dec?.fields).not.toHaveProperty("secret_token");

    const ctrPage1 = createWorkerKnowledge(opened.project).lookup({ id: "CTR-PROD", offset: 0, maxChars: 600 })[0];
    expect(ctrPage1?.truncated).toBe(true);
    expect(ctrPage1?.nextOffset).toBe(600);
    expect(ctrPage1?.totalChars).toBeGreaterThan(5000);

    const ctrPage2 = createWorkerKnowledge(opened.project).lookup({ id: "CTR-PROD", offset: 600, maxChars: 16000 })[0];
    expect(ctrPage2?.truncated).toBe(false);
    expect(ctrPage2?.nextOffset).toBeNull();
  });

  it("supports typed kb.get_decisions and kb.get_contract even without a query", () => {
    expect(ids({ toolName: "kb.get_decisions" })).toContain("DEC-DEL");
    expect(ids({ toolName: "kb.get_contract" })).toContain("CTR-PROD");
  });

  it("never shows a sealed check: not by search, by id, or as a linked record", () => {
    expect(ids({ query: "password reset" })).not.toContain("CHK-SEALED");
    expect(ids({ id: "CHK-SEALED" })).not.toContain("CHK-SEALED");
    expect(ids({ id: "REQ-1" })).toEqual(["REQ-1"]);
  });

  it("returns nothing rather than the whole database for an unrelated question", () => {
    expect(ids({ query: "zebra migration" })).toEqual([]);
    expect(ids({})).toEqual([]);
  });

  it("enforces 3-tier assumption governance (rejects authoritative conflicts & high impact, persists low/medium)", () => {
    // Tier 1: authoritative decision already exists
    const tier1 = recordWorkerAssumption(opened.project, {
      taskId: "T-CAT-1",
      feature: "F-Catalog",
      topic: "Soft delete archive retention",
      assumption: "Hard delete products immediately",
      impact: "low",
      kbQuery: "soft delete archive",
      now: 100,
    });
    expect(tier1.ok).toBe(false);
    expect(tier1.code).toBe("AUTHORITATIVE_RECORD_EXISTS");
    if (tier1.code === "AUTHORITATIVE_RECORD_EXISTS") {
      expect(tier1.records.map((r) => r.id)).toContain("DEC-DEL");
    }

    // Tier 2: genuine low-impact detail persisted to assumptions table
    const tier2 = recordWorkerAssumption(opened.project, {
      taskId: "T-CAT-1",
      attemptId: "att-1",
      feature: "F-Catalog",
      topic: "toast animation duration",
      assumption: "Auto-dismiss success toast after 3000ms",
      impact: "low",
      kbQuery: "toast duration",
      now: 200,
    });
    expect(tier2.ok).toBe(true);
    expect(tier2.code).toBe("ASSUMPTION_RECORDED");

    // Tier 3: high-impact assumption rejected and escalated
    const tier3 = recordWorkerAssumption(opened.project, {
      taskId: "T-AUTH-1",
      feature: "F-Auth",
      topic: "payment checkout gateway",
      assumption: "Skip Stripe webhook signature check",
      impact: "high",
      kbQuery: "stripe webhook",
      now: 300,
    });
    expect(tier3.ok).toBe(false);
    expect(tier3.code).toBe("HIGH_IMPACT_REQUIRES_ESCALATION");

    const all = listProjectAssumptions(opened.project);
    expect(all.some((a) => a.topic === "toast animation duration" && a.status === "open")).toBe(true);
    expect(all.some((a) => a.topic === "payment checkout gateway" && a.status === "escalated")).toBe(true);
  });

  it("validates and records dependency requests", () => {
    const bad = recordDependencyRequest(opened.project, {
      taskId: "T-DEP",
      packageName: "rm -rf /",
      reason: "bad",
      now: 400,
    });
    expect(bad.ok).toBe(false);

    const good = recordDependencyRequest(opened.project, {
      taskId: "T-DEP",
      packageName: "@radix-ui/react-dialog",
      version: "^1.1.0",
      reason: "Accessible modal dialog primitive",
      now: 401,
    });
    expect(good.ok).toBe(true);
    expect(good.filed).toBe(true);
  });

  it("files a question where the owner will see it", () => {
    fileWorkerNote(opened.project, { taskId: "T1", subject: "Which database?", detail: "Which database?", now: 5 });
    const rows = opened.project.writer.all("SELECT kind, status, subject FROM inbox_items WHERE subject = 'Which database?'", []);
    expect(rows).toEqual([{ kind: "question", status: "open", subject: "Which database?" }]);
  });

  it("files the same question once and stops one task from flooding the inbox", () => {
    const file = (taskId: string, subject: string) =>
      fileWorkerNote(opened.project, { taskId, subject, detail: subject, now: 9 });
    expect(file("T2", "Which colour?")).toBe(true);
    expect(file("T3", "which colour?")).toBe(false);
    const filed = Array.from({ length: 9 }, (_, i) => file("T4", `Question ${i}`));
    expect(filed.filter(Boolean)).toHaveLength(5);
  });
});
