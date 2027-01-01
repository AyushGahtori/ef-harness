// covers: AREA-EXEC — acceptance checks gate a finished task
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { FeaturePlanDatabase, HiddenCheckPoolStore, type HeldBackCase } from "@ef-harness/planner";
import { tempDir } from "@ef-harness/test-kit";
import { SandboxTierSelector, type SandboxTierProvider } from "@ef-harness/sandbox";
import { afterAll, describe, expect, it } from "vitest";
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
import type { EnforcingSandbox } from "../../src/execution/host-sandbox.js";
import { tempProfile } from "../bootstrap/support.js";

const TIER_D_DOUBLE_PROVIDER_TITLE = "host command test double";

interface OracleResult {
  readonly id: number;
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
}

let oracleWorker: Worker | undefined;
let oracleSeq = 0;
const oracleWaiters = new Map<number, (result: OracleResult) => void>();

/** One worker for every oracle eval. A fresh worker per check reloads TypeScript and blows the 2s file budget. */
function oracleWorkerInstance(): Worker {
  if (oracleWorker) return oracleWorker;
  oracleWorker = new Worker(
    `const { parentPort } = require("node:worker_threads");
     parentPort.on("message", (job) => {
       const out = [];
       let settled = false;
       process.cwd = () => job.cwd;
       process.stdout.write = (chunk, enc, cb) => {
         out.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
         if (typeof enc === "function") enc();
         else if (typeof cb === "function") cb();
         return true;
       };
       process.exit = (code) => {
         if (settled) return;
         settled = true;
         parentPort.postMessage({
           id: job.id,
           exitCode: code ?? 0,
           stdout: out.join(""),
           stderr: "",
           timedOut: false,
         });
         throw new Error("EF_ORACLE_EXIT");
       };
       try {
         eval(job.source);
       } catch (error) {
         if (settled) return;
         settled = true;
         parentPort.postMessage({
           id: job.id,
           exitCode: 1,
           stdout: out.join(""),
           stderr: error && error.message ? String(error.message) : String(error),
           timedOut: false,
         });
       }
     });
     process.on("unhandledRejection", () => undefined);`,
    { eval: true },
  );
  oracleWorker.on("message", (message: OracleResult) => {
    const waiter = oracleWaiters.get(message.id);
    if (!waiter) return;
    oracleWaiters.delete(message.id);
    waiter(message);
  });
  oracleWorker.on("error", (error) => {
    for (const [id, waiter] of oracleWaiters) {
      oracleWaiters.delete(id);
      waiter({ id, exitCode: 1, stdout: "", stderr: error.message, timedOut: false });
    }
  });
  return oracleWorker;
}

function runEvalDriverInWorker(
  cwd: string,
  source: string,
  timeoutMs: number,
): Promise<{ exitCode: number; stdout: string; stderr: string; timedOut: boolean }> {
  const id = ++oracleSeq;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (!oracleWaiters.delete(id)) return;
      resolve({ exitCode: 1, stdout: "", stderr: "timeout", timedOut: true });
    }, timeoutMs);
    oracleWaiters.set(id, (result) => {
      clearTimeout(timer);
      resolve(result);
    });
    oracleWorkerInstance().postMessage({ id, cwd, source });
  });
}

/** Tier D double for fast tier: executes allowlisted node -e oracle scripts without child_process. */
function fastHostCommandSandboxChoice(): EnforcingSandbox {
  const provider: SandboxTierProvider = {
    tier: "D",
    capabilities: { fileWritesEnforced: true, secretReadsDenied: false, networkEnforced: true, requiresAdmin: false },
    async probe() {
      return { tier: "D", available: true, requiresAdmin: false, capabilities: this.capabilities };
    },
    async acquireWarmInstance(spec) {
      return { id: `double-${spec.attemptId}`, tier: "D", worktreePath: spec.worktreePath, tempPath: spec.tempPath };
    },
    async executeCommand(instance, command) {
      if (command.executable !== process.execPath || command.args[0] !== "-e" || typeof command.args[1] !== "string") {
        return { exitCode: 2, stdout: "", stderr: "unsupported command", timedOut: false };
      }
      const run = await runEvalDriverInWorker(instance.worktreePath, command.args[1], command.timeoutMs);
      return run;
    },
    async spawnWrappedProcess() {
      throw new Error("the host command double does not spawn wrapped processes");
    },
    async disposeInstance() {},
  };
  const selector = new SandboxTierSelector({
    providers: { tierD: provider },
    settings: { pinTierDForLinuxParity: false },
  });
  return { selector, tier: "D", provider: TIER_D_DOUBLE_PROVIDER_TITLE };
}

/** Runs checks on the host through an injected Tier D double; the production selector holds without a real tier. */
function hostCheckSandbox(dir: string): ReturnType<typeof createCheckSandbox> {
  const choice = fastHostCommandSandboxChoice();
  return createCheckSandbox({ dataDir: dir, projectId: "test", isolation: choice.selector, tierProvider: choice.provider });
}

let sharedChecks: ReturnType<typeof createCheckSandbox> | undefined;
let sharedEngineDir: string | undefined;
let planOpened: ReturnType<typeof openHarnessDatabases> | undefined;
let planDir: string | undefined;

/** One migrated state database for the plan tests. Each open pays a full migration. */
function planDb(): ReturnType<typeof openHarnessDatabases> {
  if (!planOpened) {
    planDir = tempProfile("acceptance-plan-shared-");
    planOpened = openHarnessDatabases(globalDatabasePath(planDir), stateDatabasePath(planDir), "0.1.0-test");
  }
  return planOpened;
}

/** One engine for every check. Opening a telemetry database per test is most of the file's time. */
function sharedCheckSandbox(): ReturnType<typeof createCheckSandbox> {
  if (!sharedChecks) {
    sharedEngineDir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-check-engine-"));
    sharedChecks = hostCheckSandbox(sharedEngineDir);
  }
  return sharedChecks;
}

afterAll(async () => {
  sharedChecks?.engine.close();
  planOpened?.readers.closeAll();
  planOpened?.project.close();
  planOpened?.broker.close();
  planOpened?.telemetry.close();
  await oracleWorker?.terminate();
  oracleWorker = undefined;
  if (sharedEngineDir) fs.rmSync(sharedEngineDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
  if (planDir) fs.rmSync(planDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
});

function workspace(prefix: string): string {
  return tempDir(prefix);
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
  const revRow = db.writer.prepare("SELECT COALESCE(MAX(rev), 0) AS n FROM change_sets").get([]) as
    | { n?: unknown }
    | undefined;
  db.writer.prepare("INSERT OR REPLACE INTO meta(key, value) VALUES ('last_rev', ?)").run([String(revRow?.n ?? 0)]);
  db.writer
    .prepare(
      `INSERT OR REPLACE INTO nodes(id, kind, version, content_hash, title, text, fields, status, change_set, created_rev, updated_rev)
       VALUES (?, ?, 1, ?, ?, '', ?, 'active', 'cs-test', 1, 1)`,
    )
    .run([id, kind, `hash-${id}`, id, JSON.stringify(fields)]);
}

describe("acceptance plan collection", () => {
  it("reads the task's executable check from visible check nodes and verifies edges", () => {
    const opened = planDb();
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
      /* shared plan database closes in afterAll */
    }
  });

  it("reads sealed held-back cases without double-loading the sealed node row", () => {
    const opened = planDb();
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
      /* shared plan database closes in afterAll */
    }
  });

  it("runs a sealed case that names only an export in the file the plan traced it to", () => {
    const opened = planDb();
    const featureDb = FeaturePlanDatabase.fromState(opened.project);
    const heldBack: HeldBackCase = {
      checkId: "chk-sealed-bare",
      requirementIds: ["req-bare"],
      input: '["key","holder"]',
      expected: '"acquired"',
      ruleId: null,
      diversity: "happy",
      kind: "unit",
      entryPoint: "tryWriteLock",
      exportName: "tryWriteLock",
      assertion: "acquires",
    };
    featureDb.transaction(() => {
      featureDb.upsertNode({ id: "feat-bare", kind: "feature", title: "feat-bare", text: "", fields: {}, featureId: "feat-bare" });
      featureDb.upsertNode({ id: "req-bare", kind: "spec_item", title: "req-bare", text: "locks", fields: {}, featureId: "feat-bare" });
    });
    new HiddenCheckPoolStore(featureDb).commit([heldBack], "feat-bare", 1000);
    const spec = () => collectAcceptancePlan({ stateDb: opened.project, taskId: "t", featureId: "feat-bare", requirementIds: [] }).checks[0];
    expect(spec()?.entryPoint).toBe("tryWriteLock");
    featureDb.transaction(() => {
      featureDb.upsertNode({ id: "chk-sealed-bare", kind: "check", title: "Sealed check", text: "", fields: { sealed: true, entry_point: "src/storage/write-lock.ts" }, featureId: "feat-bare" });
    });
    expect(spec()).toMatchObject({ entryPoint: "src/storage/write-lock.ts", exportName: "tryWriteLock", expected: "acquired" });
  });

  it("returns an empty plan when the task has no check at all", () => {
    const opened = planDb();
    try {
      const plan = collectAcceptancePlan({
        stateDb: opened.project,
        taskId: "task-none",
        featureId: "feat-none",
        requirementIds: [],
      });
      expect(plan.checks).toEqual([]);
    } finally {
      /* shared plan database closes in afterAll */
    }
  });
});

describe("check execution through the sandbox", () => {
  it("passes only when the observed value equals the expectation", async () => {
    const dir = workspace("ef-check-pass-");
    writeModule(dir, "src/hello.ts", HELLO_SOURCE);
    const sandbox = sharedCheckSandbox();
    try {
      const passed = await sandbox.runner.run({ attemptId: "att-1", checkoutPath: dir, spec: HELLO_CHECK });
      expect(passed.status).toBe("pass");
      expect(passed.observed).toBe("Hello, World!");
      expect(passed.tier).toBe("D");
      expect(passed.unsandboxedOptIn).toBe(false);
      expect(passed.provider).toBe(TIER_D_DOUBLE_PROVIDER_TITLE);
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
      /* shared check sandbox closes in afterAll */
    }
  });

  it("fails a check whose module throws a contract stub marker", async () => {
    const dir = workspace("ef-check-stub-");
    writeModule(
      dir,
      "src/hello.ts",
      'throw new Error("EF_HARNESS_CONTRACT_STUB_NOT_IMPLEMENTED");\n',
    );
    const sandbox = sharedCheckSandbox();
    try {
      const run = await sandbox.runner.run({ attemptId: "att-stub", checkoutPath: dir, spec: HELLO_CHECK });
      expect(run.status).toBe("fail");
      expect(run.failure).toBe("stub_marker");
    } finally {
      /* shared check sandbox closes in afterAll */
    }
  });
});

describe("red-before-green", () => {
  it("accepts a genuine behavioral red produced by the contract stub", async () => {
    const dir = workspace("ef-rbg-red-");
    writeModule(dir, "README.md", "# base\n");
    const sandbox = sharedCheckSandbox();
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
      /* shared check sandbox closes in afterAll */
    }
  });

  it("rejects a check that is already green on base", async () => {
    const dir = workspace("ef-rbg-green-");
    writeModule(dir, "src/hello.ts", HELLO_SOURCE);
    const sandbox = sharedCheckSandbox();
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
      /* shared check sandbox closes in afterAll */
    }
  });

  it("rejects a base failure that proves nothing about behavior", async () => {
    const dir = workspace("ef-rbg-boom-");
    writeModule(dir, "src/hello.ts", 'throw new Error("boom");\n');
    const sandbox = sharedCheckSandbox();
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
      /* shared check sandbox closes in afterAll */
    }
  });

  it("refuses an empty check list instead of accepting on file existence", async () => {
    const dir = workspace("ef-rbg-none-");
    const sandbox = sharedCheckSandbox();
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
      /* shared check sandbox closes in afterAll */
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

  it("downgrades unexecutable planner pseudocode unit checks to module_contract instead of calling exports with prose", () => {
    const opened = planDb();
    seedNode(opened.project, "feat-pseudo", "feature", { feature: "feat-pseudo" });
    seedNode(opened.project, "req-pseudo", "spec_item", { feature: "feat-pseudo" });
    for (const [id, input, expected, exportName] of [
      [
        "chk-pseudo-crud",
        'create({ title: "  Buy bread  " }), update(id, { status: "completed" })',
        '{ title: "Buy bread", status: "completed" }',
        "createTaskStore",
      ],
      [
        "chk-pseudo-throws",
        'softDelete(id) then update(id, { status: "active" })',
        "throws INVALID_TRANSITION",
        "createTaskStore",
      ],
      [
        "chk-pseudo-call",
        'validateTaskTitle("   ")',
        '{ ok: false, field: "title", code: "INVALID_INPUT" }',
        "validateTaskTitle",
      ],
    ] as const) {
      seedNode(opened.project, id, "check", {
        feature: "feat-pseudo",
        kind: "unit",
        visibility: "visible",
        entry_point: "src/taskstorage/task-store.ts",
        export: exportName,
        input,
        expected,
        assertion: "expect(res).toBe(1)",
        verifies: ["req-pseudo"],
      });
      opened.project.writer
        .prepare("INSERT OR IGNORE INTO edges(src, type, dst, change_set, valid_from_rev) VALUES (?, 'verifies', 'req-pseudo', 'cs-test', 1)")
        .run([id]);
    }
    seedNode(opened.project, "chk-real-json", "check", {
      feature: "feat-pseudo",
      kind: "unit",
      visibility: "visible",
      entry_point: "src/taskstorage/task-store.ts",
      export: "validateTaskTitle",
      input: '["   "]',
      expected: '{"ok":false,"field":"title"}',
      assertion: "expect(res.ok).toBe(false)",
      verifies: ["req-pseudo"],
    });
    opened.project.writer
      .prepare("INSERT OR IGNORE INTO edges(src, type, dst, change_set, valid_from_rev) VALUES ('chk-real-json', 'verifies', 'req-pseudo', 'cs-test', 1)")
      .run([]);

    const plan = collectAcceptancePlan({
      stateDb: opened.project,
      taskId: "task-sqlite-store",
      featureId: "feat-pseudo",
      requirementIds: ["req-pseudo"],
      writeScope: ["src/taskstorage/task-store.ts"],
    });

    const byId = new Map(plan.checks.map((c) => [c.checkId, c]));
    expect(byId.get("chk-pseudo-crud")?.assertion).toBe("module_contract");
    expect(byId.get("chk-pseudo-throws")?.assertion).toBe("module_contract");
    expect(byId.get("chk-pseudo-call")?.assertion).toBe("module_contract");
    expect(byId.get("chk-real-json")?.assertion).not.toBe("module_contract");

    // Feature-landing callers omit writeScope; unexecutable planner examples must still downgrade.
    const landingPlan = collectAcceptancePlan({
      stateDb: opened.project,
      taskId: "task-sqlite-store",
      featureId: "feat-pseudo",
      requirementIds: ["req-pseudo"],
    });
    const landingById = new Map(landingPlan.checks.map((c) => [c.checkId, c]));
    expect(landingById.get("chk-pseudo-crud")?.assertion).toBe("module_contract");
    expect(landingById.get("chk-pseudo-throws")?.assertion).toBe("module_contract");
    expect(landingById.get("chk-pseudo-call")?.assertion).toBe("module_contract");
    expect(landingById.get("chk-real-json")?.assertion).not.toBe("module_contract");
  });

  it("marks synthesized completion-task fallback module_contract checks as preservation so Phase 0 stubs do not trigger false_green_on_base", () => {
    const opened = planDb();
    const plan = collectAcceptancePlan({
      stateDb: opened.project,
      taskId: "FI-APP",
      featureId: "phase0-foundation",
      requirementIds: [],
      writeScope: ["e2e/**", "src/server.ts"],
      taskType: "completion",
    });
    expect(plan.checks).toHaveLength(1);
    expect(plan.checks[0]?.entryPoint).toBe("src/server.ts");
    expect(plan.checks[0]?.assertion).toBe("module_contract");
    expect(plan.checks[0]?.preservation).toBe(true);
  });
});
