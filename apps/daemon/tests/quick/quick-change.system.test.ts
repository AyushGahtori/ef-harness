// covers: B14, M2 (quick fix, feature, look), M6 "use them?" — a real git project, a fake coding provider, no network
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { WorktreeIsolationSelector } from "@ef-harness/sandbox";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openHarnessDatabases } from "../../src/bootstrap/databases.js";
import { globalDatabasePath, stateDatabasePath } from "../../src/bootstrap/paths.js";
import { classifyMessage } from "../../src/chat/classify-message.js";
import { frontDesk, takeRoute, type FrontDeskDeps } from "../../src/chat/front-desk.js";
import { quickState, undoKept } from "../../src/chat/quick-change.js";
import { writeConnectionRouting } from "../../src/connections/routing-settings.js";
import { answerDocumentOffer, findUserDocuments, offerUserDocuments } from "../../src/discovery/user-documents.js";
import { BuildCoordinator } from "../../src/execution/build-coordinator.js";
import { createModelGateway } from "../../src/models/model-gateway.js";
import { PipelineOrchestrator } from "../../src/pipeline/pipeline-orchestrator.js";
import { ProjectRuntimeManager } from "../../src/project/project-runtime.js";
import { tempProfile } from "../bootstrap/support.js";

vi.setConfig({ testTimeout: 240_000, hookTimeout: 60_000 });

const cleanup: string[] = [];
const closers: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
  for (const dir of cleanup.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      // Windows can hold a worktree open for a moment.
    }
  }
});

const PAGE = 'export const button = { label: "Save", text: "Save" };\n';

type Answer = { name: string; arguments: Record<string, unknown> }[];

/** A local model: each coding call gets the next tool calls. */
async function fakeCoder(answers: Answer[]): Promise<{ url: string; calls: string[] }> {
  const calls: string[] = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += String(chunk)));
    req.on("end", () => {
      if (req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: "tiny-coder" }] }));
        return;
      }
      calls.push(body);
      const tools = (answers[calls.length - 1] ?? [{ name: "harness.submit_candidate", arguments: {} }]).map((call, index) => ({
        index,
        id: `c${String(calls.length)}-${String(index)}`,
        function: { name: call.name, arguments: JSON.stringify(call.arguments) },
      }));
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(
        `data: ${JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: tools }, finish_reason: "tool_calls" }], usage: { prompt_tokens: 10, completion_tokens: 5 } })}\n\ndata: [DONE]\n\n`,
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  return { url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/v1`, calls };
}

const editButton = (to: string): Answer => [
  { name: "search_replace", arguments: { blocks: `src/button.js\n<<<<<<< SEARCH\n${PAGE}=======\n${PAGE.replaceAll("Save", to)}>>>>>>> REPLACE\n` } },
];

/** An existing app the person made: git, one screen file and a test that passes. */
async function existing(answers: Answer[], sorted: Record<string, unknown>, planned?: Record<string, unknown>) {
  const profileDir = tempProfile("ef-quick-prof-");
  const folder = tempProfile("ef-quick-ws-");
  cleanup.push(profileDir, folder);
  const run = (...args: string[]) =>
    spawnSync("git", ["-C", folder, "-c", "user.name=Me", "-c", "user.email=me@example.invalid", ...args], { encoding: "utf8", windowsHide: true }).stdout.trim();
  fs.mkdirSync(path.join(folder, "src"));
  fs.writeFileSync(path.join(folder, "src", "button.js"), PAGE);
  fs.writeFileSync(path.join(folder, "index.html"), "<!doctype html><title>App</title>\n");
  fs.writeFileSync(path.join(folder, "package.json"), JSON.stringify({ name: "app", type: "module", scripts: { test: "node test.js" } }));
  fs.writeFileSync(path.join(folder, "test.js"), 'import { button } from "./src/button.js";\nif (!button.label) process.exit(1);\n');
  run("init", "-b", "main");
  run("config", "core.autocrlf", "false");
  run("add", "-A");
  run("commit", "-m", "mine");

  const opened = openHarnessDatabases(globalDatabasePath(profileDir), stateDatabasePath(profileDir), "test");
  const manager = new ProjectRuntimeManager({ profileDir, broker: opened.broker });
  closers.push(() => {
    manager.close();
    opened.broker.close();
    opened.project.close();
    opened.telemetry.close();
  });
  const runtime = await manager.createProject({ workspaceDir: folder, title: "Mine", inPlace: true });
  runtime.stateDb.setMeta("sandbox_run_unsandboxed", "true");
  const coder = await fakeCoder(answers);
  writeConnectionRouting(opened.broker, { activeBackend: { kind: "local", id: "ollama", model: "default", effort: "high" } });
  const gateway = createModelGateway({ projectId: runtime.projectId });
  const build = new BuildCoordinator({
    projectRuntime: manager,
    modelGateway: gateway,
    pipelineOrchestrator: new PipelineOrchestrator({ projectRuntime: manager, modelGateway: gateway }),
    profileDir,
    getBroker: () => opened.broker,
    getTelemetry: () => opened.telemetry,
    openCodeBinaryPath: "no-such-opencode-binary",
    localModelUrls: { ollama: coder.url, lmstudio: "http://127.0.0.1:9/v1" },
  });

  const asked: string[] = [];
  const model = {
    adapterForRole: (role: string) => ({
      completeJson: async () => {
        asked.push(role);
        return { parsed: role === "taskAuthor" ? planned : sorted };
      },
    }),
  } as never;
  const deps: FrontDeskDeps = {
    build,
    gateway: model,
    classify: (_runtime, text) => classifyMessage(model, { text, tasks: [] }),
  };
  /** One typed message. Null: it takes the road it always took (the interview). */
  const say = async (text: string): Promise<string | null> => {
    const route = await frontDesk(runtime, text, deps);
    return route ? takeRoute(runtime, text, route, deps) : null;
  };
  const commits = () => Number(run("rev-list", "--count", "HEAD"));
  const page = () => fs.readFileSync(path.join(folder, "src", "button.js"), "utf8");
  /** EF closed and opened again: only what is on disk is left. */
  const reopen = async () => {
    manager.close();
    const again = new ProjectRuntimeManager({ profileDir, broker: opened.broker });
    closers.push(() => again.close());
    return again.openProject({ workspaceDir: folder });
  };
  return { say, run, commits, page, folder, runtime, build, deps, reopen, modelCalls: () => asked.length + coder.calls.length };
}

/** Only Windows has the guard that runs an app's tests without asking. Elsewhere the person says yes first. */
const allowWhereNoGuard = (app: Awaited<ReturnType<typeof existing>>): void => {
  if (process.platform !== "win32") app.runtime.stateDb.setMeta("package_install", "allowed");
};

describe("a small change to an existing project (B14)", () => {
  it("changes it on a copy, checks it, shows it, and lands one commit only after yes", async () => {
    const app = await existing([editButton("Store")], { kind: "change", small: true });
    allowWhereNoGuard(app);

    const shown = await app.say("change the button text to Store");
    expect(shown).toContain("Small fix is ready on a separate copy. Changed: src/button.js.");
    expect(shown).toContain('+export const button = { label: "Store", text: "Store" };');
    expect(shown).toContain("Tests: passed.");
    expect(shown).toContain("Start check: passed.");
    expect(shown).toContain("Say yes to keep it");
    expect(app.page()).toBe(PAGE);
    expect(app.commits()).toBe(1);
    expect(app.modelCalls()).toBeLessThan(10);

    const kept = await app.say("yes");
    expect(kept).toContain("It is in your project as one commit");
    expect(app.commits()).toBe(2);
    expect(app.page()).toContain('label: "Store"');
    expect(app.run("status", "--porcelain", "--untracked-files=no")).toBe("");
    expect(app.run("branch", "--list", "harness/quick/*")).toBe("");
  });

  it("lets the plan's checks follow the new words, and back again on undo", async () => {
    const app = await existing([editButton("Store")], { kind: "change", small: true });
    allowWhereNoGuard(app);
    const fields = (words: string) => ({ kind: "ui", feature: "F", visibility: "visible", entry_point: `/ role=button[name=${words}]`, assertion: `expect(page.getByText('${words}')).toBeVisible()`, journey_steps: [{ do: "click", target: `role=button[name=${words}]` }, { do: "expectText", text: "Save the date" }] });
    app.runtime.stateDb.writer.run("INSERT INTO change_sets(id, rev, origin, author, created_at, summary) VALUES ('c', 900, 'chat', 'steering', 1, 's')");
    app.runtime.stateDb.writer.run("INSERT INTO nodes (id, kind, title, text, fields, status, version, content_hash, created_rev, updated_rev, change_set) VALUES ('chk', 'check', 'c', '', ?, 'active', 1, 'h', 1, 1, 'c')", [JSON.stringify(fields("Save"))]);
    const stored = () => JSON.parse(String((app.runtime.stateDb.writer.get("SELECT fields FROM nodes WHERE id = 'chk'") as { fields: string }).fields)) as unknown;
    await app.say("change the button text to Store");
    expect(stored()).toEqual(fields("Save"));
    await app.say("yes");
    expect(stored()).toEqual(fields("Store"));
    expect(undoKept(app.runtime).undone).toBe(true);
    expect(stored()).toEqual(fields("Save"));
  });

  it("uses the packages EF installed for the build when the folder has none", async () => {
    const app = await existing([editButton("Store")], { kind: "change", small: true });
    app.runtime.stateDb.setMeta("package_install", "allowed");
    fs.mkdirSync(path.join(app.folder, "dep"));
    fs.writeFileSync(path.join(app.folder, "dep", "package.json"), JSON.stringify({ name: "dep", version: "1.0.0", type: "module", main: "index.js" }));
    fs.writeFileSync(path.join(app.folder, "dep", "index.js"), "export default 1;\n");
    fs.writeFileSync(path.join(app.folder, "package.json"), JSON.stringify({ name: "app", version: "1.0.0", type: "module", scripts: { test: "node test.js" }, dependencies: { dep: "file:dep" } }));
    fs.writeFileSync(path.join(app.folder, "package-lock.json"), JSON.stringify({ name: "app", version: "1.0.0", lockfileVersion: 3, requires: true, packages: { "": { name: "app", version: "1.0.0", dependencies: { dep: "file:dep" } }, dep: { version: "1.0.0" }, "node_modules/dep": { resolved: "dep", link: true } } }));
    fs.writeFileSync(path.join(app.folder, ".gitignore"), "node_modules/\n");
    fs.writeFileSync(path.join(app.folder, "test.js"), 'import dep from "dep";\nif (dep !== 1) process.exit(1);\n');
    app.run("add", "-A");
    app.run("commit", "-m", "use a package");
    expect(await app.say("change the button text to Store")).toContain("Tests: passed.");
  });

  it("checks a project whose packages are junctions, as pnpm installs them, and leaves them alone", async () => {
    const app = await existing([editButton("Store")], { kind: "change", small: true });
    allowWhereNoGuard(app);
    const store = path.join(app.folder, "node_modules", ".pnpm", "dep@1");
    fs.mkdirSync(store, { recursive: true });
    fs.writeFileSync(path.join(store, "package.json"), JSON.stringify({ name: "dep", type: "module", main: "index.js" }));
    fs.writeFileSync(path.join(store, "index.js"), "export default 1;\n");
    fs.symlinkSync(store, path.join(app.folder, "node_modules", "dep"), "junction");
    fs.writeFileSync(path.join(app.folder, "test.js"), 'import dep from "dep";\nif (dep !== 1) process.exit(1);\n');
    app.run("commit", "-am", "use a package");

    const shown = await app.say("change the button text to Store");
    expect(shown).toContain("Tests: passed.");
    expect(fs.readFileSync(path.join(store, "index.js"), "utf8")).toBe("export default 1;\n");
  });

  it("offers the waiting change as a card, and undoes a kept one with one revert, only when safe", async () => {
    const app = await existing([editButton("Store")], { kind: "change", small: true });
    await app.say("change the button text to Store");
    expect(quickState(app.runtime).waiting).toMatchObject({ kind: "change", files: ["src/button.js"] });
    await app.say("yes");
    expect(quickState(app.runtime).waiting).toBeNull();
    expect(quickState(app.runtime).kept?.title).toContain("button text");

    const file = path.join(app.folder, "src", "button.js");
    const kept = app.page();
    fs.writeFileSync(file, "mine\n");
    expect(undoKept(app.runtime)).toMatchObject({ undone: false });
    expect(app.page()).toBe("mine\n");
    fs.writeFileSync(file, kept);

    expect(undoKept(app.runtime)).toMatchObject({ undone: true });
    expect(app.page()).toBe(PAGE);
    expect(app.commits()).toBe(3);
    expect(app.run("status", "--porcelain", "--untracked-files=no")).toBe("");
    expect(quickState(app.runtime).kept).toBeNull();
  });

  it("leaves the folder clean when later work makes the undo conflict", async () => {
    const app = await existing([editButton("Store")], { kind: "change", small: true });
    await app.say("change the button text to Store");
    await app.say("yes");
    fs.writeFileSync(path.join(app.folder, "src", "button.js"), "later\n");
    app.run("commit", "-am", "later work");
    expect(undoKept(app.runtime)).toMatchObject({ undone: false });
    expect(app.page()).toBe("later\n");
    expect(app.commits()).toBe(3);
    expect(app.run("status", "--porcelain", "--untracked-files=no")).toBe("");
  });

  it("never carries the change, or other commits, onto another branch", async () => {
    const app = await existing([editButton("Store")], { kind: "change", small: true });
    app.run("branch", "stable");
    fs.writeFileSync(path.join(app.folder, "unreleased.txt"), "not for stable\n");
    app.run("add", "-A");
    app.run("commit", "-m", "unreleased work");
    await app.say("change the button text to Store");
    app.run("checkout", "-q", "stable");

    const refused = await app.say("yes");
    expect(refused).toContain("Nothing was changed.");
    expect(app.commits()).toBe(1);
    expect(app.page()).toBe(PAGE);

    app.run("checkout", "-q", "main");
    expect(await app.say("yes")).toContain("It is in your project as one commit");
    expect(app.page()).toContain('label: "Store"');
  });

  it("starts an app with its own code only after a yes to running it, and offers the check after keep", async () => {
    const app = await existing([editButton("Store")], { kind: "change", small: true });
    // The start script leaves a mark beside the project: present only if the app's code ran on this PC.
    const mark = path.join(app.folder, "..", `${path.basename(app.folder)}-started`);
    cleanup.push(mark);
    fs.writeFileSync(path.join(app.folder, "server.js"), [
      'import fs from "node:fs";',
      'import http from "node:http";',
      `fs.writeFileSync(${JSON.stringify(mark)}, "ran");`,
      'http.createServer((q, s) => s.end("ok")).listen(Number(process.env.PORT), "127.0.0.1");',
      "",
    ].join("\n"));
    fs.writeFileSync(path.join(app.folder, "package.json"), JSON.stringify({ name: "app", type: "module", packageManager: "npm@11.0.0", scripts: { test: "node test.js", start: "node server.js" } }));
    fs.mkdirSync(path.join(app.folder, ".ef"));
    fs.writeFileSync(path.join(app.folder, ".ef", "project.yaml"), "packageManager: npm\n");
    app.run("add", "-A");
    app.run("commit", "-m", "a server");

    const shown = await app.say("fix the button text, it is broken: change it to Store");
    expect(shown).toContain("Start check: not run (you have not allowed EF to run this app");
    expect(fs.existsSync(mark)).toBe(false);

    const kept = await app.say("yes");
    expect(kept).toContain('Say "run the start check"');
    expect(fs.existsSync(mark)).toBe(false);

    expect(await app.say("run the start check")).toBe("Start check: passed.");
    expect(fs.existsSync(mark)).toBe(true);
    expect(await frontDesk(app.runtime, "run the start check", { classify: async () => ({ kind: "talk", targets: [] }) } as never)).not.toEqual({ kind: "start_check" });
  });

  it("starts it during the check once you have allowed EF to run the app", async () => {
    const app = await existing([editButton("Store")], { kind: "change", small: true });
    fs.writeFileSync(path.join(app.folder, "server.js"), 'import http from "node:http";\nhttp.createServer((q, s) => s.end("ok")).listen(Number(process.env.PORT), "127.0.0.1");\n');
    fs.writeFileSync(path.join(app.folder, "package.json"), JSON.stringify({ name: "app", type: "module", packageManager: "npm@11.0.0", scripts: { test: "node test.js", start: "node server.js" } }));
    fs.mkdirSync(path.join(app.folder, ".ef"));
    fs.writeFileSync(path.join(app.folder, ".ef", "project.yaml"), "packageManager: npm\n");
    app.run("add", "-A");
    app.run("commit", "-m", "a server");
    app.runtime.stateDb.setMeta("package_install", "allowed");

    const shown = await app.say("change the button text to Store");
    expect(shown).toContain("Start check: passed.");
    expect(await app.say("yes")).not.toContain("start check");
  });

  /** A test script that leaves a mark beside the project: present only if it ran with your own rights. */
  async function markingTests() {
    const app = await existing([editButton("Store")], { kind: "change", small: true });
    const mark = path.join(app.folder, "..", `${path.basename(app.folder)}-tested`);
    cleanup.push(mark);
    fs.writeFileSync(path.join(app.folder, "test.js"), `import fs from "node:fs";\ntry { fs.writeFileSync(${JSON.stringify(mark)}, "ran"); } catch {}\n`);
    app.run("commit", "-am", "a test that leaves a mark");
    return { app, mark };
  }
  /** A PC with no sandbox at all. */
  const unguard = (build: BuildCoordinator) => {
    build.sandboxChoice = { selector: new WorktreeIsolationSelector(), tier: "none", provider: null, verdict: {} as never };
  };

  it("does not run the tests with no sandbox and no yes, says so, and offers them after keep", async () => {
    const { app, mark } = await markingTests();
    unguard(app.build);
    const shown = await app.say("change the button text to Store");
    expect(shown).toContain("Tests: not run (you have not allowed EF to run this app");
    expect(fs.existsSync(mark)).toBe(false);
    expect(await app.say("yes")).toContain('The tests have not been run. Say "run the tests"');
    expect(fs.existsSync(mark)).toBe(false);
    expect(await app.say("run the tests")).toBe("Tests: passed.");
    expect(fs.existsSync(mark)).toBe(true);
  });

  it("runs the tests with no sandbox once you have allowed EF to run the app", async () => {
    const { app, mark } = await markingTests();
    unguard(app.build);
    app.runtime.stateDb.setMeta("package_install", "allowed");
    expect(await app.say("change the button text to Store")).toContain("Tests: passed.");
    expect(fs.existsSync(mark)).toBe(true);
    expect(await app.say("yes")).not.toContain("tests have not been run");
  });

  it.skipIf(process.platform !== "win32")("runs the tests inside the Windows guard without that yes", async () => {
    const { app, mark } = await markingTests();
    expect(await app.say("change the button text to Store")).toContain("Tests: passed.");
    expect(fs.existsSync(mark)).toBe(false);
  });

  it("changes nothing on no", async () => {
    const app = await existing([editButton("Store")], { kind: "change", small: true });
    await app.say("change the button text to Store");
    expect(await app.say("no")).toContain("Thrown away");
    expect(app.commits()).toBe(1);
    expect(app.page()).toBe(PAGE);
    expect(app.run("branch", "--list", "harness/quick/*")).toBe("");
  });

  it("says when the change broke the tests", async () => {
    const app = await existing([editButton("")], { kind: "change", small: true });
    allowWhereNoGuard(app);
    expect(await app.say("change the button text to nothing")).toContain("Tests: FAILED after this change.");
    expect(app.page()).toBe(PAGE);
  });

  it("looks for a named fault on the unchanged copy and says whether it is gone", async () => {
    const app = await existing([editButton("Store")], { kind: "change", small: true });
    allowWhereNoGuard(app);
    fs.writeFileSync(path.join(app.folder, "test.js"), 'import { button } from "./src/button.js";\nif (button.label !== "Store") process.exit(1);\n');
    app.run("commit", "-am", "a failing test");
    const shown = await app.say("fix the button label, it is broken");
    expect(shown).toContain("Before the change, tests failed on the unchanged copy. After it, it passes now, so that failure is gone.");
  });

  it("does not claim a fix when no check showed the fault", async () => {
    const app = await existing([editButton("Store")], { kind: "change", small: true });
    expect(await app.say("the save button does not work")).toContain("The checks did not show the fault on the unchanged copy");
  });

  it("leaves your own uncommitted edit alone when it is in the same file", async () => {
    const app = await existing([editButton("Store")], { kind: "change", small: true });
    await app.say("change the button text to Store");
    fs.writeFileSync(path.join(app.folder, "src", "button.js"), "mine\n");
    expect(await app.say("yes")).toContain("Nothing was changed.");
    expect(app.page()).toBe("mine\n");
    expect(app.commits()).toBe(1);
  });
});

describe('"undo" typed in chat for a small fix', () => {
  /** A finished app with one kept fix. The model sorts every later message as `sorted` says. */
  async function kept() {
    const sorted: Record<string, unknown> = { kind: "change", small: true };
    const app = await existing([editButton("Store")], sorted);
    allowWhereNoGuard(app);
    await app.say("change the button text to Store");
    const keep = async () => void (await app.say("yes"));
    const undo = () => {
      delete sorted.small;
      sorted.kind = "undo";
    };
    return { ...app, sorted, keep, undo };
  }
  const task = (app: Awaited<ReturnType<typeof kept>>, id: string, title: string, state: string): void => {
    const db = app.runtime.stateDb.writer;
    db.run("INSERT OR IGNORE INTO change_sets(id, rev, origin, author, created_at, summary) VALUES ('c', 900, 'chat', 'steering', 1, 's')");
    db.run("INSERT INTO nodes (id, kind, title, text, fields, status, version, content_hash, created_rev, updated_rev, change_set) VALUES (?, 'task', ?, '', '{}', 'active', 1, 'h', 1, 1, 'c')", [id, title]);
    db.run("INSERT INTO task_runtime(task, feature, state, level, epoch, submission_pending, updated_rev) VALUES (?, 'f', ?, 'L1', 1, 0, 1)", [id, state]);
  };

  it("takes the last fix out, says which, and a second undo takes nothing else", async () => {
    const app = await kept();
    await app.keep();
    app.undo();
    const reply = await app.say("take it back");
    expect(reply).toContain('Taken back the small fix "change the button text to Store".');
    expect(app.page()).toBe(PAGE);
    expect(app.commits()).toBe(3);
    expect(await app.say("undo")).toContain("The last small fix is already taken back.");
    expect(app.commits()).toBe(3);
  });

  it("drops a fix that is only proposed", async () => {
    const app = await kept();
    app.undo();
    expect(await app.say("undo that")).toBe("Thrown away. Your project is as it was.");
    expect(quickState(app.runtime).waiting).toBeNull();
    expect(app.commits()).toBe(1);
    expect(await app.say("undo")).toContain("already taken back");
  });

  it("leaves a named feature to the usual road", async () => {
    const app = await kept();
    await app.keep();
    task(app, "task-1", "Daily reminders", "ACCEPTED");
    // With planned work the app is no longer "unplanned"; it is a finished one.
    vi.spyOn(app.runtime, "phase", "get").mockReturnValue("complete");
    app.undo();
    app.sorted.targets = ["task-1"];
    for (const words of ["undo the reminders", "remove the daily reminders feature"]) {
      expect(await frontDesk(app.runtime, words, app.deps)).not.toEqual({ kind: "undo" });
    }
    expect(app.commits()).toBe(2);
    // Said alone it is the fix, whatever the model guessed it was about.
    expect(await frontDesk(app.runtime, "undo", app.deps)).toEqual({ kind: "undo" });
  });

  it("asks when it could be either, and waits for the answer", async () => {
    const app = await kept();
    await app.keep();
    task(app, "task-steer-1", "Add a countdown timer", "READY");
    vi.spyOn(app.runtime, "phase", "get").mockReturnValue("complete");
    app.undo();
    const asked = await app.say("undo that");
    expect(asked).toContain('the last small fix ("change the button text to Store") or "Add a countdown timer"?');
    expect(app.commits()).toBe(2);
    expect(await app.say("undo the small fix")).toContain("Taken back the small fix");
    expect(app.page()).toBe(PAGE);
  });

  it("does not guess at words that match nothing", async () => {
    const app = await kept();
    await app.keep();
    app.undo();
    expect(await app.say("undo the dark mode")).toContain('Do you mean the last small fix ("change the button text to Store")?');
    expect(app.commits()).toBe(2);
    expect(await app.say("annule ça")).toContain("Taken back the small fix");
  });

  it("shows the refusal as it is, and does nothing while a build runs", async () => {
    const app = await kept();
    await app.keep();
    app.undo();
    vi.spyOn(app.build, "isRunning", "get").mockReturnValue(true);
    expect(await app.say("undo")).toBe("EF is changing code. Try again when it has finished.");
    expect(app.commits()).toBe(2);
    vi.restoreAllMocks();
    fs.writeFileSync(path.join(app.folder, "src", "button.js"), "mine\n");
    expect(await app.say("undo")).toBe("You have edits of your own in the same files. Commit or move them, then try again. Nothing was changed.");
    expect(app.page()).toBe("mine\n");
  });

  it("still works after EF was closed and opened again", async () => {
    const app = await kept();
    await app.keep();
    app.undo();
    const runtime = await app.reopen();
    const route = await frontDesk(runtime, "undo the last change", app.deps);
    expect(route).toEqual({ kind: "undo" });
    expect(await takeRoute(runtime, "undo the last change", route!, app.deps)).toContain("Taken back the small fix");
    expect(app.page()).toBe(PAGE);
  });
});

describe("a feature in an existing project (M2)", () => {
  it("asks, plans only that feature, and builds it after yes", async () => {
    const plan = { title: "Cancel button", brief: "Add a cancel label beside the save button.", files: ["src/cancel.js"] };
    const app = await existing(
      [[{ name: "write_new_file", arguments: { path: "src/cancel.js", content: 'export const cancel = "Cancel";\n' } }]],
      { kind: "add" },
      plan,
    );
    const planned = await app.say("add a cancel button");
    expect(planned).toContain("Feature: Cancel button");
    expect(planned).toContain("It would change: src/cancel.js.");
    expect(fs.existsSync(path.join(app.folder, "src", "cancel.js"))).toBe(false);

    const built = await app.say("yes");
    expect(built).toContain("The feature is ready on a separate copy. Changed: src/cancel.js.");
    expect(app.commits()).toBe(1);
    await app.say("yes");
    expect(app.commits()).toBe(2);
    expect(fs.existsSync(path.join(app.folder, "src", "cancel.js"))).toBe(true);
  });

  it("answers a question about the code by looking, and leaves a finished app's large work to steering", async () => {
    const app = await existing([], { kind: "question" });
    expect(await frontDesk(app.runtime, "how does the button work?", { classify: async () => ({ kind: "question", targets: [] }) } as never)).toEqual({ kind: "look" });
    const done = { ...app.runtime, phase: "complete" } as typeof app.runtime;
    const big = { classify: async () => ({ kind: "add", targets: [] }) } as never;
    expect(await frontDesk(done, "add user accounts", big)).toBeNull();
  });
});

describe("your own documents (M6)", () => {
  it("are used only after you say yes, and the held message goes on", async () => {
    const dir = tempProfile("ef-quick-docs-");
    cleanup.push(dir);
    fs.writeFileSync(path.join(dir, "ARCHITECTURE.md"), "# A\n".repeat(2_000));
    fs.writeFileSync(path.join(dir, "TODO.md"), "- later\n");
    for (const [answer, used] of [["yes", true], ["no", false]] as const) {
      const meta = new Map<string, string>();
      const db = { getMeta: (key: string) => meta.get(key) ?? null, setMeta: (key: string, value: string) => void meta.set(key, value) };
      offerUserDocuments(db, findUserDocuments(dir));
      expect(answerDocumentOffer(db, "add dark mode", "used")).toEqual({
        reply: "I found ARCHITECTURE.md (3 pages) and TODO.md (1 page) in your folder. Use them? Say yes or no.",
      });
      expect(answerDocumentOffer(db, "what?", "used")).toHaveProperty("reply");
      expect(answerDocumentOffer(db, answer, "used")).toEqual({ text: "add dark mode" });
      expect((meta.get("used") ?? "").includes("ARCHITECTURE.md")).toBe(used);
      expect(answerDocumentOffer(db, "another message", "used")).toBeNull();
    }
  });
});
