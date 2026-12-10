import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ProjectRuntimeManager } from "../../src/project/project-runtime.js";

export const FAKE_OPENCODE_ACP = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../packages/runtime-adapters/tests/opencode/fake-opencode-acp.mjs",
);

export function hashOf(text: string): string {
  return crypto.createHash("sha256").update(text).digest("hex");
}

export function seedProjectWithWaveTasks(
  db: Awaited<ReturnType<ProjectRuntimeManager["createProject"]>>["stateDb"],
  tasks: ReadonlyArray<{
    readonly taskId: string;
    readonly featureId: string;
    readonly title: string;
    readonly state?: string;
    readonly dependsOn?: readonly string[];
    readonly writeScope?: readonly string[];
    readonly check?: {
      readonly checkId: string;
      readonly entryPoint: string;
      readonly exportName?: string;
      readonly input: string;
      readonly expected: string;
    };
  }>,
): void {
  const csId = "cs-seed-wave1";
  const revRow = db.writer.prepare("SELECT COALESCE(MAX(rev), 0) AS n FROM change_sets").get([]) as
    | { n?: unknown }
    | undefined;
  const rev = Number(revRow?.n ?? 0) + 1;
  db.writer
    .prepare(
      "INSERT OR IGNORE INTO change_sets(id, rev, origin, author, created_at, summary) VALUES (?, ?, 'planner', 'planner', 1000, 'seed wave1')",
    )
    .run([csId, rev]);
  const seenFeatures = new Set<string>();
  for (const task of tasks) {
    if (!seenFeatures.has(task.featureId)) {
      seenFeatures.add(task.featureId);
      const featFields = JSON.stringify({ feature: task.featureId, surface: "web" });
      db.writer
        .prepare(
          `INSERT OR IGNORE INTO nodes(id, kind, version, content_hash, title, text, fields, status, change_set, created_rev, updated_rev)
           VALUES (?, 'feature', 1, ?, ?, '', ?, 'active', ?, ?, ?)`,
        )
        .run([task.featureId, hashOf(featFields), `Feature ${task.featureId}`, featFields, csId, rev, rev]);
    }
    const reqId = `req-${task.taskId}`;
    const reqFields = JSON.stringify({ feature: task.featureId, text: task.title });
    db.writer
      .prepare(
        `INSERT OR IGNORE INTO nodes(id, kind, version, content_hash, title, text, fields, status, change_set, created_rev, updated_rev)
         VALUES (?, 'spec_item', 1, ?, ?, ?, ?, 'active', ?, ?, ?)`,
      )
      .run([reqId, hashOf(reqFields), `Requirement for ${task.taskId}`, task.title, reqFields, csId, rev, rev]);

    const taskFields = JSON.stringify({
      feature: task.featureId,
      write_scope: [...(task.writeScope ?? ["src/**"])],
      band: "wave1",
    });
    db.writer
      .prepare(
        `INSERT OR REPLACE INTO nodes(id, kind, version, content_hash, title, text, fields, status, change_set, created_rev, updated_rev)
         VALUES (?, 'task', 1, ?, ?, ?, ?, 'active', ?, ?, ?)`,
      )
      .run([task.taskId, hashOf(taskFields), task.title, task.title, taskFields, csId, rev, rev]);

    db.writer
      .prepare(
        `INSERT OR REPLACE INTO task_runtime(task, feature, state, level, epoch, submission_pending, updated_rev)
         VALUES (?, ?, ?, 'L1', 1, 0, ?)`,
      )
      .run([task.taskId, task.featureId, task.state ?? "READY", rev]);
    db.writer
      .prepare(
        `INSERT OR IGNORE INTO edges(src, type, dst, change_set, valid_from_rev)
         VALUES (?, 'implements', ?, ?, ?)`,
      )
      .run([task.taskId, reqId, csId, rev]);
    if (task.check !== undefined) {
      const checkFields = JSON.stringify({
        visibility: "visible",
        kind: "unit",
        entry_point: task.check.entryPoint,
        ...(task.check.exportName !== undefined ? { export: task.check.exportName } : {}),
        input: task.check.input,
        expected: task.check.expected,
        assertion: `${task.check.checkId} observes ${task.check.expected}`,
        feature: task.featureId,
        verifies: [reqId],
        belongs_to: [task.featureId],
      });
      db.writer
        .prepare(
          `INSERT OR REPLACE INTO nodes(id, kind, version, content_hash, title, text, fields, status, change_set, created_rev, updated_rev)
           VALUES (?, 'check', 1, ?, ?, ?, ?, 'active', ?, ?, ?)`,
        )
        .run([task.check.checkId, hashOf(checkFields), task.check.checkId, task.check.checkId, checkFields, csId, rev, rev]);
      db.writer
        .prepare(
          `INSERT OR IGNORE INTO edges(src, type, dst, change_set, valid_from_rev)
           VALUES (?, 'verifies', ?, ?, ?)`,
        )
        .run([task.check.checkId, reqId, csId, rev]);
    }
    for (const dep of task.dependsOn ?? []) {
      db.writer
        .prepare(
          `INSERT OR IGNORE INTO edges(src, type, dst, change_set, valid_from_rev)
           VALUES (?, 'depends_on', ?, ?, ?)`,
        )
        .run([task.taskId, dep, csId, rev]);
    }
  }
}

export function seedMultiFeatureProject(
  db: Awaited<ReturnType<ProjectRuntimeManager["createProject"]>>["stateDb"],
  features: ReadonlyArray<{
    readonly featureId: string;
    readonly taskId: string;
    readonly title: string;
    readonly state?: string;
    readonly writeScope: readonly string[];
    readonly dependsOn?: readonly string[];
    readonly check: {
      readonly checkId: string;
      readonly entryPoint: string;
      readonly exportName: string;
      readonly input: string;
      readonly expected: string;
    };
  }>,
): void {
  const csId = "cs-seed-final-audit";
  const revRow = db.writer.prepare("SELECT COALESCE(MAX(rev), 0) AS n FROM change_sets").get([]) as
    | { n?: unknown }
    | undefined;
  const rev = Number(revRow?.n ?? 0) + 1;
  db.writer
    .prepare(
      "INSERT OR IGNORE INTO change_sets(id, rev, origin, author, created_at, summary) VALUES (?, ?, 'planner', 'planner', 1000, 'seed final audit')",
    )
    .run([csId, rev]);
  db.writer.prepare("INSERT OR REPLACE INTO meta(key, value) VALUES ('last_rev', ?)").run([String(rev)]);

  for (const feat of features) {
    const featFields = JSON.stringify({ feature: feat.featureId, surface: "cli" });
    db.writer
      .prepare(
        `INSERT OR IGNORE INTO nodes(id, kind, version, content_hash, title, text, fields, status, change_set, created_rev, updated_rev)
         VALUES (?, 'feature', 1, ?, ?, '', ?, 'active', ?, ?, ?)`,
      )
      .run([feat.featureId, hashOf(featFields), `Feature ${feat.featureId}`, featFields, csId, rev, rev]);

    const reqId = `req-${feat.taskId}`;
    const reqFields = JSON.stringify({ feature: feat.featureId, text: feat.title });
    db.writer
      .prepare(
        `INSERT OR REPLACE INTO nodes(id, kind, version, content_hash, title, text, fields, status, change_set, created_rev, updated_rev)
         VALUES (?, 'spec_item', 1, ?, ?, ?, ?, 'active', ?, ?, ?)`,
      )
      .run([reqId, hashOf(reqFields), `Requirement for ${feat.taskId}`, feat.title, reqFields, csId, rev, rev]);

    const taskFields = JSON.stringify({
      feature: feat.featureId,
      write_scope: [...feat.writeScope],
      band: "wave1",
    });
    db.writer
      .prepare(
        `INSERT OR REPLACE INTO nodes(id, kind, version, content_hash, title, text, fields, status, change_set, created_rev, updated_rev)
         VALUES (?, 'task', 1, ?, ?, ?, ?, 'active', ?, ?, ?)`,
      )
      .run([feat.taskId, hashOf(taskFields), feat.title, feat.title, taskFields, csId, rev, rev]);

    db.writer
      .prepare(
        `INSERT OR REPLACE INTO task_runtime(task, feature, state, level, epoch, submission_pending, updated_rev)
         VALUES (?, ?, ?, 'L1', 1, 0, ?)`,
      )
      .run([feat.taskId, feat.featureId, feat.state ?? "READY", rev]);

    db.writer
      .prepare(
        `INSERT OR IGNORE INTO edges(src, type, dst, change_set, valid_from_rev)
         VALUES (?, 'implements', ?, ?, ?)`,
      )
      .run([feat.taskId, reqId, csId, rev]);

    const checkFields = JSON.stringify({
      visibility: "visible",
      kind: "unit",
      entry_point: feat.check.entryPoint,
      export: feat.check.exportName,
      input: feat.check.input,
      expected: feat.check.expected,
      assertion: `${feat.check.checkId} observes ${feat.check.expected}`,
      feature: feat.featureId,
      verifies: [reqId],
      belongs_to: [feat.featureId],
    });
    db.writer
      .prepare(
        `INSERT OR REPLACE INTO nodes(id, kind, version, content_hash, title, text, fields, status, change_set, created_rev, updated_rev)
         VALUES (?, 'check', 1, ?, ?, ?, ?, 'active', ?, ?, ?)`,
      )
      .run([feat.check.checkId, hashOf(checkFields), feat.check.checkId, feat.check.checkId, checkFields, csId, rev, rev]);

    db.writer
      .prepare(
        `INSERT OR IGNORE INTO edges(src, type, dst, change_set, valid_from_rev)
         VALUES (?, 'verifies', ?, ?, ?)`,
      )
      .run([feat.check.checkId, reqId, csId, rev]);

    for (const dep of feat.dependsOn ?? []) {
      db.writer
        .prepare(
          `INSERT OR IGNORE INTO edges(src, type, dst, change_set, valid_from_rev)
           VALUES (?, 'depends_on', ?, ?, ?)`,
        )
        .run([feat.taskId, dep, csId, rev]);
    }
  }
}

export function applyCheapGitEnv(gitConfigPath: string): void {
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  process.env.GIT_CONFIG_GLOBAL = gitConfigPath;
  process.env.GIT_CONFIG_COUNT = "4";
  process.env.GIT_CONFIG_KEY_0 = "gc.auto";
  process.env.GIT_CONFIG_VALUE_0 = "0";
  process.env.GIT_CONFIG_KEY_1 = "maintenance.auto";
  process.env.GIT_CONFIG_VALUE_1 = "false";
  process.env.GIT_CONFIG_KEY_2 = "core.fsync";
  process.env.GIT_CONFIG_VALUE_2 = "none";
  process.env.GIT_CONFIG_KEY_3 = "core.fscache";
  process.env.GIT_CONFIG_VALUE_3 = "true";
}