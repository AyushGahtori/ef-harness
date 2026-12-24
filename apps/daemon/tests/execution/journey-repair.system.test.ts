// covers: AREA-AUDIT — the finished app is used like a person would; what does not work is repaired and checked again
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { tempDir } from "@ef-harness/test-kit";
import { parseJourneySteps } from "@ef-harness/planner";
import { openHarnessDatabases } from "../../src/bootstrap/databases.js";
import { globalDatabasePath, stateDatabasePath } from "../../src/bootstrap/paths.js";
import { BuildCoordinator, type BuildTaskExecutor } from "../../src/execution/build-coordinator.js";
import { runJourneys, type FeatureJourney } from "../../src/execution/journey-check.js";
import { adviseCrossCuttingRules } from "../../src/execution/rule-advisory.js";
import { launchAuditBrowser, type AuditBrowser } from "../../src/execution/playwright-browser-port.js";
import { createModelGateway } from "../../src/models/model-gateway.js";
import { ApprovalGateStore } from "../../src/pipeline/approval-gate.js";
import { PipelineOrchestrator } from "../../src/pipeline/pipeline-orchestrator.js";
import { ProjectRuntimeManager } from "../../src/project/project-runtime.js";
import { tempProfile } from "../bootstrap/support.js";
import { seedMultiFeatureProject } from "./execution-test-helpers.js";

const cleanup: string[] = [];

afterEach(() => {
  for (const dir of cleanup.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      // Windows can hold a worktree open for a moment.
    }
  }
});

/** A reading list. With `working` false the Add button is drawn and does nothing. */
const server = (working: boolean, keeps = true): string => `const http = require("node:http");
const { books: tag } = require("./src/index.ts");
const books = [];
http.createServer((req, res) => {
  if (req.url === "/api/books") {
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify(books));
  }
  let body = "";
  req.on("data", (chunk) => (body += chunk));
  req.on("end", () => {
    if (req.method === "POST") {
      ${keeps ? 'books.push(new URLSearchParams(body).get("title"));' : ""}
      res.writeHead(303, { location: "/" });
      return res.end();
    }
    res.writeHead(200, { "content-type": "text/html" });
    res.end('<!doctype html><title>Books</title><h1>Books</h1>${working ? '<form method="post" action="/">' : "<div>"}<input aria-label="Title" name="title"><button>Add book</button>${working ? "</form>" : "</div>"}<ul>' + books.map((b) => "<li title=" + tag("x") + ">" + b + "</li>").join("") + "</ul>");
  });
}).listen(Number(process.env[["PO", "RT"].join("")]), "127.0.0.1", () => console.log("ready"));
`;

const BOOKS = "export function books(value: string): string {\n  return `books:${value}`;\n}\n";

const STEPS = [
  { do: "goto", path: "/" },
  { do: "fill", target: "label=Title", value: "Dune" },
  { do: "click", target: "role=button[name=Add book]" },
  { do: "expectText", text: "Dune" },
  { do: "reload" },
  { do: "expectText", text: "Dune" },
];
const FAILED_STEP = 'step 4 of 6 (expect the text "Dune"): it never appeared';

/** Stands in for the browser: reads the served HTML and submits a form when its button is clicked. */
function browserDouble(): AuditBrowser {
  const page = () => {
    let url = "";
    let html = "";
    const values = new URLSearchParams();
    const load = async (to: string, init?: RequestInit) => {
      const response = await fetch(to, init);
      url = response.url;
      html = await response.text();
      return { status: () => response.status };
    };
    const locator = (found: () => boolean, act: { fill?: (value: string) => void; click?: () => Promise<unknown> } = {}) => {
      const self = {
        first: () => self,
        waitFor: async () => {
          if (!found()) throw new Error("not there");
        },
        fill: async (value: string) => {
          if (!found()) throw new Error("no such field");
          act.fill?.(value);
        },
        click: async () => {
          if (!found()) throw new Error("no such button");
          await act.click?.();
        },
      };
      return self;
    };
    return {
      on: () => undefined,
      goto: (to: string) => load(to),
      reload: () => load(url),
      waitForLoadState: async () => undefined,
      getByRole: (_role: string, options: { name: RegExp }) =>
        locator(() => new RegExp(`<button>${options.name.source}</button>`, "i").test(html), {
          click: async () => {
            if (/<form method="post"[\s\S]*<button>/.test(html)) await load(url, { method: "POST", body: values });
          },
        }),
      getByLabel: (label: string) => locator(() => html.includes(`aria-label="${label}"`), { fill: (value) => values.set("title", value) }),
      getByText: (text: string) => locator(() => html.replace(/<[^>]*>/g, " ").includes(text)),
    };
  };
  return {
    newContext: async () => ({ newPage: async () => page() as never, close: async () => undefined }),
    close: async () => undefined,
  };
}

function fixture(working: boolean): string {
  const dir = tempDir("ef-journey-app");
  fs.writeFileSync(path.join(dir, "package.json"), '{"name":"books","private":true,"scripts":{"dev":"node server.js"}}');
  fs.writeFileSync(path.join(dir, "server.js"), server(working));
  fs.mkdirSync(path.join(dir, "src"));
  fs.writeFileSync(path.join(dir, "src", "index.ts"), BOOKS);
  return dir;
}

const journey = (steps: unknown, featureId = "feat-books"): FeatureJourney => ({ featureId, title: "Reading list", steps: parseJourneySteps(steps) });

async function run(working: boolean, journeys: readonly FeatureJourney[], launch?: () => Promise<AuditBrowser>) {
  return runJourneys({ journeys, checkoutPath: fixture(working), stateDir: tempDir("ef-journey-jobs"), ...(launch ? { ports: { launch } } : {}) });
}

describe("feature journeys", () => {
  it("drops a journey that expects nothing or has a step that cannot run", () => {
    expect(parseJourneySteps(STEPS)).toHaveLength(6);
    expect(parseJourneySteps([{ do: "goto", path: "/" }, { do: "click", target: "text=Go" }])).toEqual([]);
    expect(parseJourneySteps([{ do: "hover" }, { do: "expectText", text: "x" }])).toEqual([]);
  });

  it("names the step where a button that does nothing fails, and counts what was not tested", async () => {
    const results = await run(false, [journey(STEPS), { featureId: "feat-none", title: "Export", steps: [] }], async () => browserDouble());
    expect(results.find((item) => item.featureId === "feat-books")).toMatchObject({ status: "failed", detail: FAILED_STEP });
    expect(results.find((item) => item.featureId === "feat-none")).toMatchObject({ status: "not_tested", detail: "no journey was planned for it" });
  }, 120_000);

  it("tests an API without a browser, and says not tested when there is no browser", async () => {
    const api = [{ do: "request", method: "GET", path: "/api/books" }, { do: "expectStatus", status: 200 }, { do: "expectBody", contains: "[]" }];
    const results = await run(true, [journey(api, "feat-api"), journey(STEPS)], async () => {
      throw new Error("No browser to check the app with.");
    });
    expect(results.map((item) => [item.featureId, item.status])).toEqual([
      ["feat-api", "passed"],
      ["feat-books", "not_tested"],
    ]);
  }, 120_000);

  it("the same steps in a real browser, when this computer has one", async (context) => {
    try {
      await (await launchAuditBrowser()).close();
    } catch {
      context.skip();
    }
    expect((await run(false, [journey(STEPS)]))[0]).toMatchObject({ status: "failed", detail: FAILED_STEP });
    expect((await run(true, [journey(STEPS)]))[0]).toMatchObject({ status: "passed" });
  }, 180_000);

  it("a dead button fails the build with the step named; with repair on it is fixed, by a second worker when the first is stuck, and the second check passes", async () => {
    const profileDir = tempProfile("ef-repair-prof-");
    const workspaceDir = tempProfile("ef-repair-ws-");
    cleanup.push(profileDir, workspaceDir);
    const opened = openHarnessDatabases(globalDatabasePath(profileDir), stateDatabasePath(profileDir), "test");
    const manager = new ProjectRuntimeManager({ profileDir, broker: opened.broker });
    try {
      const runtime = await manager.createProject({ workspaceDir, title: "Books" });
      new ApprovalGateStore(runtime.stateDb).approveStart({ explicitStartBuildClick: true });
      seedMultiFeatureProject(runtime.stateDb, [
        {
          featureId: "feat-books",
          taskId: "task-books",
          title: "Add a book",
          writeScope: ["package.json", "server.js", "src/index.ts"],
          check: { checkId: "check-books", entryPoint: "src/index.ts", exportName: "books", input: "x", expected: "books:x" },
        },
      ]);
      const row = runtime.stateDb.writer.prepare("SELECT fields FROM nodes WHERE id = 'check-books'").get([]) as { fields: string };
      runtime.stateDb.writer
        .prepare("UPDATE nodes SET fields = ?, version = version + 1 WHERE id = 'check-books'")
        .run([JSON.stringify({ ...JSON.parse(row.fields), gate: "feature_journey", journey_steps: STEPS })]);
      runtime.stateDb.setMeta("sandbox_run_unsandboxed", "true");

      const handoffs: string[] = [];
      const taskExecutor: BuildTaskExecutor = async ({ taskId, worktreePath, brief }) => {
        handoffs.push(taskId);
        if (taskId.startsWith("repair:")) {
          expect(brief).toContain(FAILED_STEP);
          // The first one says it cannot, so a second one gets the whole app and the reason.
          if (handoffs.filter((id) => id === "repair:feat-books").length === 1) return "the cause is in another part";
          // Its button works now, but the book is not kept: the feature is used again at once, and that is repaired too.
          const repairs = handoffs.filter((id) => id === "repair:feat-books").length;
          fs.writeFileSync(path.join(worktreePath, "server.js"), server(true, repairs > 2));
          return;
        }
        fs.mkdirSync(path.join(worktreePath, "src"), { recursive: true });
        fs.writeFileSync(path.join(worktreePath, "src", "index.ts"), BOOKS);
        fs.writeFileSync(path.join(worktreePath, "server.js"), server(false));
        fs.writeFileSync(path.join(worktreePath, "package.json"), '{"name":"books","private":true,"scripts":{"dev":"node server.js"}}\n');
      };
      const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
      const gateway = createModelGateway({ projectId: runtime.projectId });
      const coordinator = new BuildCoordinator({
        projectRuntime: manager,
        modelGateway: gateway,
        pipelineOrchestrator: new PipelineOrchestrator({ projectRuntime: manager, modelGateway: gateway }),
        profileDir,
        getBroker: () => opened.broker,
        openCodeBinaryPath: "no-such-opencode-binary",
        onEvents: (batch) => events.push(...batch),
      });
      const options = { skipPhase0: true, maxRetriesPerTask: 0, taskExecutor, finalAuditPorts: { launch: async () => browserDouble() } };

      const first = await coordinator.startBuild(runtime, { ...options, repairRounds: 0 });
      expect(first.status, first.message).toBe("failed");
      expect(first.behaviour).toMatchObject({ tested: [], failed: [{ featureId: "feat-books", detail: FAILED_STEP }], notTested: [] });
      expect(first.finalAudit.blockingFindings!.map((item) => item.detail).join()).toContain(FAILED_STEP);
      // At landing the pages are not joined yet, so a page journey is judged on the finished app only.
      expect(events.find((event) => event.type === "build.journey")?.payload).toMatchObject({ status: "not_tested", pending: true, detail: expect.stringContaining("not tried yet") });

      const second = await coordinator.startBuild(runtime, options);
      expect(handoffs.filter((id) => id === "repair:feat-books")).toHaveLength(3);
      expect(events.filter((event) => event.type === "build.repair_done").map((event) => event.payload["round"])).toEqual([1, 1]);
      expect(second.status, `${second.message} ${JSON.stringify(second.finalAudit)}`).toBe("completed");
      expect(second.behaviour).toMatchObject({ tested: [{ featureId: "feat-books" }], failed: [], notTested: [] });
    } finally {
      manager.close();
      opened.broker.close();
      opened.project.close();
      opened.telemetry.close();
    }
  }, 600_000);
});

describe("cross-cutting rules at landing", () => {
  it("reports a rule the feature breaks, and one nothing checks, without refusing anything", async () => {
    const profileDir = tempProfile("ef-rules-prof-");
    const workspaceDir = tempProfile("ef-rules-ws-");
    cleanup.push(profileDir, workspaceDir);
    const opened = openHarnessDatabases(globalDatabasePath(profileDir), stateDatabasePath(profileDir), "test");
    const manager = new ProjectRuntimeManager({ profileDir, broker: opened.broker });
    try {
      const runtime = await manager.createProject({ workspaceDir, title: "Rules" });
      seedMultiFeatureProject(runtime.stateDb, [
        { featureId: "feat-pay", taskId: "task-pay", title: "Pay", writeScope: ["src/pay.ts"], check: { checkId: "check-pay", entryPoint: "src/pay.ts", exportName: "pay", input: "x", expected: "y" } },
      ]);
      const patch = (id: string, more: Record<string, unknown>) => {
        const row = runtime.stateDb.writer.prepare("SELECT fields FROM nodes WHERE id = ?").get([id]) as { fields: string };
        runtime.stateDb.writer.prepare("UPDATE nodes SET fields = ?, version = version + 1 WHERE id = ?").run([JSON.stringify({ ...JSON.parse(row.fields), ...more }), id]);
      };
      patch("task-pay", { touches: ["money", "form_input"] });
      patch("req-task-pay", { rule_id: "X-04" });
      const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
      const coordinator = { emit: (batch: typeof events) => events.push(...batch) } as never;
      const sandbox = { runner: { run: async () => ({ status: "fail" }) } } as never;
      const task = { taskId: "task-pay", featureId: "feat-pay", implementsRequirementIds: ["req-task-pay"] } as never;

      const advice = await adviseCrossCuttingRules(coordinator, runtime, sandbox, workspaceDir, "feat-pay", [task]);

      expect(advice).toContainEqual({ ruleId: "X-04", problem: "check_failed", checkIds: ["check-pay"] });
      expect(advice).toContainEqual({ ruleId: "X-02", problem: "no_check", checkIds: [] });
      expect(events.map((event) => event.type)).toEqual(["build.rules_advisory"]);
    } finally {
      manager.close();
      opened.broker.close();
      opened.project.close();
      opened.telemetry.close();
    }
  }, 120_000);
});

describe("a broken rule at the final check", () => {
  it("blocks the build, is repaired by a coding task, and the second check passes", async () => {
    const profileDir = tempProfile("ef-rulefix-prof-");
    const workspaceDir = tempProfile("ef-rulefix-ws-");
    cleanup.push(profileDir, workspaceDir);
    const opened = openHarnessDatabases(globalDatabasePath(profileDir), stateDatabasePath(profileDir), "test");
    const manager = new ProjectRuntimeManager({ profileDir, broker: opened.broker });
    try {
      const runtime = await manager.createProject({ workspaceDir, title: "Books" });
      new ApprovalGateStore(runtime.stateDb).approveStart({ explicitStartBuildClick: true });
      seedMultiFeatureProject(runtime.stateDb, [
        { featureId: "feat-books", taskId: "task-books", title: "Books", writeScope: ["package.json", "src/index.ts"], check: { checkId: "check-books", entryPoint: "src/index.ts", exportName: "books", input: "x", expected: "books:x" } },
      ]);
      const row = runtime.stateDb.writer.prepare("SELECT fields FROM nodes WHERE id = 'task-books'").get([]) as { fields: string };
      runtime.stateDb.writer.prepare("UPDATE nodes SET fields = ?, version = version + 1 WHERE id = 'task-books'").run([JSON.stringify({ ...JSON.parse(row.fields), touches: ["personal_data", "logging"] })]);
      runtime.stateDb.setMeta("sandbox_run_unsandboxed", "true");

      const LEAKY = "export function books(value: string, user?: { password?: string }): string {\n  console.log(user?.password);\n  return `books:${value}`;\n}\n";
      const briefs: string[] = [];
      const taskExecutor: BuildTaskExecutor = async ({ taskId, worktreePath, brief }) => {
        fs.mkdirSync(path.join(worktreePath, "src"), { recursive: true });
        if (taskId.startsWith("repair:")) briefs.push(brief);
        fs.writeFileSync(path.join(worktreePath, "src", "index.ts"), taskId.startsWith("repair:") ? BOOKS : LEAKY);
        if (!taskId.startsWith("repair:")) fs.writeFileSync(path.join(worktreePath, "package.json"), '{"name":"books","private":true}\n');
      };
      const gateway = createModelGateway({ projectId: runtime.projectId });
      const coordinator = new BuildCoordinator({
        projectRuntime: manager,
        modelGateway: gateway,
        pipelineOrchestrator: new PipelineOrchestrator({ projectRuntime: manager, modelGateway: gateway }),
        profileDir,
        getBroker: () => opened.broker,
        openCodeBinaryPath: "no-such-opencode-binary",
      });
      const options = { skipPhase0: true, maxRetriesPerTask: 0, taskExecutor };

      const first = await coordinator.startBuild(runtime, { ...options, repairRounds: 0 });
      expect(first.status, first.message).toBe("failed");
      expect((first.finalAudit.blockingFindings ?? []).map((item) => item.detail).join(), `${first.message} ${JSON.stringify(first.finalAudit)}`).toContain("src/index.ts:2 (rule X-07)");

      const second = await coordinator.startBuild(runtime, options);
      expect(briefs.join()).toContain("(rule X-07)");
      expect(second.status, `${second.message} ${JSON.stringify(second.finalAudit)}`).toBe("completed");
    } finally {
      manager.close();
      opened.broker.close();
      opened.project.close();
      opened.telemetry.close();
    }
  }, 600_000);
});

describe("a final check that could not run", () => {
  it("pauses the build instead of calling it finished, and /build runs the check again", async () => {
    const profileDir = tempProfile("ef-unrun-prof-");
    const workspaceDir = tempProfile("ef-unrun-ws-");
    cleanup.push(profileDir, workspaceDir);
    const opened = openHarnessDatabases(globalDatabasePath(profileDir), stateDatabasePath(profileDir), "test");
    const manager = new ProjectRuntimeManager({ profileDir, broker: opened.broker });
    try {
      const runtime = await manager.createProject({ workspaceDir, title: "Books" });
      new ApprovalGateStore(runtime.stateDb).approveStart({ explicitStartBuildClick: true });
      seedMultiFeatureProject(runtime.stateDb, [
        { featureId: "feat-books", taskId: "task-books", title: "Books", writeScope: ["package.json", "src/index.ts"], check: { checkId: "check-books", entryPoint: "src/index.ts", exportName: "books", input: "x", expected: "books:x" } },
      ]);
      const row = runtime.stateDb.writer.prepare("SELECT fields FROM nodes WHERE id = 'task-books'").get([]) as { fields: string };
      runtime.stateDb.writer.prepare("UPDATE nodes SET fields = ?, version = version + 1 WHERE id = 'task-books'").run([JSON.stringify({ ...JSON.parse(row.fields), touches: ["personal_data", "logging"] })]);
      runtime.stateDb.setMeta("sandbox_run_unsandboxed", "true");

      const taskExecutor: BuildTaskExecutor = async ({ worktreePath }) => {
        fs.mkdirSync(path.join(worktreePath, "src"), { recursive: true });
        fs.writeFileSync(path.join(worktreePath, "src", "index.ts"), BOOKS);
        fs.writeFileSync(path.join(worktreePath, "package.json"), '{"name":"books","private":true}\n');
      };
      const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
      const gateway = createModelGateway({ projectId: runtime.projectId });
      const coordinator = new BuildCoordinator({
        projectRuntime: manager,
        modelGateway: gateway,
        pipelineOrchestrator: new PipelineOrchestrator({ projectRuntime: manager, modelGateway: gateway }),
        profileDir,
        getBroker: () => opened.broker,
        openCodeBinaryPath: "no-such-opencode-binary",
        onEvents: (batch) => events.push(...batch),
      });
      const options = { skipPhase0: true, maxRetriesPerTask: 0, taskExecutor };
      const real = coordinator.completionAudit.bind(coordinator);
      coordinator.completionAudit = async () => ({ ran: false, runId: null, reason: "completion wave failed: the disk is full" });

      const first = await coordinator.startBuild(runtime, options);
      expect(first.status, first.message).toBe("paused");
      expect(first.message).toContain("Say /build to run the check again. Reason: the disk is full");
      expect(events.findLast((event) => event.type === "build.completed")?.payload).toMatchObject({ finalCheckUnrun: true, readyToLand: false });

      coordinator.completionAudit = real;
      const second = await coordinator.startBuild(runtime, options);
      expect(second.status, `${second.message} ${JSON.stringify(second.finalAudit)}`).toBe("completed");
      expect(second.message).toContain("Not tried: ");
    } finally {
      manager.close();
      opened.broker.close();
      opened.project.close();
      opened.telemetry.close();
    }
  }, 600_000);
});
