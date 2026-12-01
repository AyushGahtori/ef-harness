import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { FeaturePlanDatabase, HiddenCheckPoolStore, type HeldBackCase } from "@ef-harness/planner";
import { afterEach, describe, expect, it } from "vitest";
import { openHarnessDatabases } from "../../src/bootstrap/databases.js";
import { globalDatabasePath, stateDatabasePath } from "../../src/bootstrap/paths.js";
import {
  buildCheckCommand,
  coerceExpected,
  collectAcceptancePlan,
  createCheckSandbox,
  materializeContractStubs,
  proveRedBeforeGreen,
  type AcceptanceCheckSpec,
} from "../../src/execution/acceptance-checks.js";
import { tempProfile } from "../bootstrap/support.js";

const cleanup: string[] = [];

afterEach(() => {
  while (cleanup.length > 0) {
    const dir = cleanup.pop();
    if (dir === undefined) continue;
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
    } catch {
      // A still-open sqlite handle on Windows leaves the temp dir behind; harmless for the suite.
    }
  }
});

function workspace(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanup.push(dir);
  return dir;
}

function writeModule(dir: string, rel: string, source: string): void {
  const target = path.join(dir, rel);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, source, "utf8");
}

const HELLO_SOURCE = 'export function greet(name: string): string {\n  return `Hello, ${name}!`;\n}\n';

const HELLO_CHECK: AcceptanceCheckSpec = {
  checkId: "chk-hello",
  checkVersion: 1,
  requirementId: "req-hello",
  visibility: "visible",
  kind: "unit",
  surface: "unit",
  entryPoint: "src/hello.ts",
  exportName: "greet",
  input: "World",
  expected: "Hello, World!",
  assertion: "greet('World') returns 'Hello, World!'",
};

function seedNode(
  db: ReturnType<typeof openHarnessDatabases>["project"],
  id: string,
  kind: string,
  fields: Record<string, unknown>,
): void {
  db.writer
    .prepare(
      `INSERT OR IGNORE INTO change_sets(id, rev, origin, author, created_at, summary)
       VALUES ('cs-test', (SELECT COALESCE(MAX(rev), 0) + 1 FROM change_sets), 'planner', 'test', 1, 'test seed')`,
    )
    .run([]);
  db.writer
    .prepare(
      `INSERT OR REPLACE INTO nodes(id, kind, version, content_hash, title, text, fields, status, change_set, created_rev, updated_rev)
       VALUES (?, ?, 1, ?, ?, '', ?, 'active', 'cs-test', 1, 1)`,
    )
    .run([id, kind, `hash-${id}`, id, JSON.stringify(fields)]);
}

describe("acceptance plan collection", () => {
  it("reads the task's executable check from visible check nodes and verifies edges", () => {
    const dir = tempProfile("acceptance-plan-");
    cleanup.push(dir);
    const opened = openHarnessDatabases(globalDatabasePath(dir), stateDatabasePath(dir), "0.1.0-test");
    try {
      seedNode(opened.project, "feat-1", "feature", { feature: "feat-1" });
      seedNode(opened.project, "req-1", "spec_item", { feature: "feat-1" });
      seedNode(opened.project, "chk-1", "check", {
        visibility: "visible",
        kind: "unit",
        entry_point: "src/hello.ts",
        export: "greet",
        input: "World",
        expected: "Hello, World!",
        assertion: "greet returns the greeting",
        feature: "feat-1",
        verifies: ["req-1"],
      });
      opened.project.writer
        .prepare("INSERT OR IGNORE INTO edges(src, type, dst, change_set, valid_from_rev) VALUES ('chk-1','verifies','req-1','cs-test',1)")
        .run([]);

      const plan = collectAcceptancePlan({
        stateDb: opened.project,
        taskId: "task-1",
        featureId: "feat-1",
        requirementIds: ["req-1"],
      });

      expect(plan.checks).toHaveLength(1);
      expect(plan.checks[0]).toMatchObject({
        checkId: "chk-1",
        requirementId: "req-1",
        visibility: "visible",
        entryPoint: "src/hello.ts",
        exportName: "greet",
        expected: "Hello, World!",
      });
      expect(plan.requirementIds).toEqual(["req-1"]);
    } finally {
      opened.project.close();
      opened.broker.close();
      opened.telemetry.close();
    }
  });

  it("reads sealed held-back cases without double-loading the sealed node row", () => {
    const dir = tempProfile("acceptance-sealed-");
    cleanup.push(dir);
    const opened = openHarnessDatabases(globalDatabasePath(dir), stateDatabasePath(dir), "0.1.0-test");
    try {
      // The planner owns change-set revisions, so the nodes and the sealed case are created through
      // `FeaturePlanDatabase` rather than raw SQL.
      const featureDb = FeaturePlanDatabase.fromState(opened.project);
      featureDb.transaction(() => {
        featureDb.upsertNode({
          id: "feat-2",
          kind: "feature",
          title: "feat-2",
          text: "",
          fields: { feature: "feat-2" },
          featureId: "feat-2",
        });
        featureDb.upsertNode({
          id: "req-2",
          kind: "spec_item",
          title: "req-2",
          text: "greets a boundary name",
          fields: { feature: "feat-2" },
          featureId: "feat-2",
        });
      });
      const store = new HiddenCheckPoolStore(featureDb);
      const heldBack: HeldBackCase = {
        checkId: "chk-sealed-2",
        requirementIds: ["req-2"],
        input: "Duke",
        expected: "Hello, Duke!",
        ruleId: null,
        diversity: "boundary",
        kind: "unit",
        entryPoint: "src/hello.ts",
        assertion: "greet greets the boundary name",
      };
      store.commit([heldBack], "feat-2", 1000);

      const plan = collectAcceptancePlan({
        stateDb: opened.project,
        taskId: "task-2",
        featureId: "feat-2",
        requirementIds: ["req-2"],
      });

      expect(plan.checks).toHaveLength(1);
      expect(plan.checks[0]).toMatchObject({
        checkId: "chk-sealed-2",
        visibility: "sealed",
        requirementId: "req-2",
        expected: "Hello, Duke!",
      });
    } finally {
      opened.project.close();
      opened.broker.close();
      opened.telemetry.close();
    }
  });

  it("returns an empty plan when the task has no check at all", () => {
    const dir = tempProfile("acceptance-empty-");
    cleanup.push(dir);
    const opened = openHarnessDatabases(globalDatabasePath(dir), stateDatabasePath(dir), "0.1.0-test");
    try {
      const plan = collectAcceptancePlan({
        stateDb: opened.project,
        taskId: "task-none",
        featureId: "feat-none",
        requirementIds: [],
      });
      expect(plan.checks).toEqual([]);
    } finally {
      opened.project.close();
      opened.broker.close();
      opened.telemetry.close();
    }
  });
});

describe("check execution through the sandbox", () => {
  it("passes only when the observed value equals the expectation", async () => {
    const dir = workspace("ef-check-pass-");
    writeModule(dir, "src/hello.ts", HELLO_SOURCE);
    const sandbox = createCheckSandbox({ dataDir: dir, projectId: "test", runUnsandboxed: true, unsandboxedOptIn: true });
    try {
      const passed = await sandbox.runner.run({ attemptId: "att-1", checkoutPath: dir, spec: HELLO_CHECK });
      expect(passed.status).toBe("pass");
      expect(passed.observed).toBe("Hello, World!");
      expect(passed.tier).toBe("UNSANDBOXED");
      expect(passed.unsandboxedOptIn).toBe(true);
      expect(passed.provider).toBeNull();
      expect(passed.stdout).toContain("ef-oracle@1");

      const mismatched = await sandbox.runner.run({
        attemptId: "att-2",
        checkoutPath: dir,
        spec: { ...HELLO_CHECK, expected: "Hello, Duke!" },
      });
      expect(mismatched.status).toBe("fail");
      expect(mismatched.failure).toBe("assertion");
      expect(mismatched.observed).toBe("Hello, World!");
    } finally {
      sandbox.engine.close();
    }
  });

  it("fails a check whose module throws a contract stub marker", async () => {
    const dir = workspace("ef-check-stub-");
    writeModule(
      dir,
      "src/hello.ts",
      'throw new Error("EF_HARNESS_CONTRACT_STUB_NOT_IMPLEMENTED");\n',
    );
    const sandbox = createCheckSandbox({ dataDir: dir, projectId: "test", runUnsandboxed: true, unsandboxedOptIn: true });
    try {
      const run = await sandbox.runner.run({ attemptId: "att-stub", checkoutPath: dir, spec: HELLO_CHECK });
      expect(run.status).toBe("fail");
      expect(run.failure).toBe("stub_marker");
    } finally {
      sandbox.engine.close();
    }
  });
});

describe("red-before-green", () => {
  it("accepts a genuine behavioral red produced by the contract stub", async () => {
    const dir = workspace("ef-rbg-red-");
    writeModule(dir, "README.md", "# base\n");
    const sandbox = createCheckSandbox({ dataDir: dir, projectId: "test", runUnsandboxed: true, unsandboxedOptIn: true });
    try {
      const verdict = await proveRedBeforeGreen({
        checks: [HELLO_CHECK],
        runner: sandbox.runner,
        baseCheckoutPath: dir,
        attemptId: "att-rbg-1",
      });
      expect(verdict.ok).toBe(true);
      if (verdict.ok) {
        expect(verdict.stubs).toEqual(["src/hello.ts"]);
        expect(verdict.reds[0]?.failure).toBe("stub_marker");
      }
    } finally {
      sandbox.engine.close();
    }
  });

  it("rejects a check that is already green on base", async () => {
    const dir = workspace("ef-rbg-green-");
    writeModule(dir, "src/hello.ts", HELLO_SOURCE);
    const sandbox = createCheckSandbox({ dataDir: dir, projectId: "test", runUnsandboxed: true, unsandboxedOptIn: true });
    try {
      const verdict = await proveRedBeforeGreen({
        checks: [HELLO_CHECK],
        runner: sandbox.runner,
        baseCheckoutPath: dir,
        attemptId: "att-rbg-2",
      });
      expect(verdict.ok).toBe(false);
      if (!verdict.ok) expect(verdict.reason).toBe("false_green_on_base");
    } finally {
      sandbox.engine.close();
    }
  });

  it("rejects a base failure that proves nothing about behavior", async () => {
    const dir = workspace("ef-rbg-boom-");
    writeModule(dir, "src/hello.ts", 'throw new Error("boom");\n');
    const sandbox = createCheckSandbox({ dataDir: dir, projectId: "test", runUnsandboxed: true, unsandboxedOptIn: true });
    try {
      const verdict = await proveRedBeforeGreen({
        checks: [HELLO_CHECK],
        runner: sandbox.runner,
        baseCheckoutPath: dir,
        attemptId: "att-rbg-3",
      });
      expect(verdict.ok).toBe(false);
      if (!verdict.ok) {
        expect(verdict.reason).toBe("check_not_behavioral");
        expect(verdict.failure).toBe("import_error");
      }
    } finally {
      sandbox.engine.close();
    }
  });

  it("refuses an empty check list instead of accepting on file existence", async () => {
    const dir = workspace("ef-rbg-none-");
    const sandbox = createCheckSandbox({ dataDir: dir, projectId: "test", runUnsandboxed: true, unsandboxedOptIn: true });
    try {
      const verdict = await proveRedBeforeGreen({
        checks: [],
        runner: sandbox.runner,
        baseCheckoutPath: dir,
        attemptId: "att-rbg-4",
      });
      expect(verdict.ok).toBe(false);
      if (!verdict.ok) expect(verdict.reason).toBe("missing_required_checks");
    } finally {
      sandbox.engine.close();
    }
  });
});

describe("driver details", () => {
  it("coerces JSON expectations and keeps prose expectations as strings", () => {
    expect(coerceExpected("Hello, World!")).toBe("Hello, World!");
    expect(coerceExpected("42")).toBe(42);
    expect(coerceExpected("true")).toBe(true);
    expect(coerceExpected('["a","b"]')).toEqual(["a", "b"]);
    expect(coerceExpected("{not json")).toBe("{not json");
  });

  it("does not overwrite an entry point that already exists", () => {
    const dir = workspace("ef-stubs-");
    writeModule(dir, "src/hello.ts", HELLO_SOURCE);
    const stubs = materializeContractStubs(dir, [HELLO_CHECK]);
    expect(stubs).toEqual([]);
    expect(fs.readFileSync(path.join(dir, "src/hello.ts"), "utf8")).toBe(HELLO_SOURCE);
  });

  it("uses an explicit command instead of the oracle driver when one is pinned", () => {
    const command = buildCheckCommand({ ...HELLO_CHECK, command: ["node", "-e", "process.exit(0)"] });
    expect(command).toEqual(["node", "-e", "process.exit(0)"]);
  });
});
