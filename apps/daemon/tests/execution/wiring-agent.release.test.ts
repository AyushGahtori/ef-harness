// covers: AREA-EXEC — features never edit the shared menu; one checked wiring step adds them all to it
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GitWorkspace } from "@ef-harness/planner";
import { openHarnessDatabases } from "../../src/bootstrap/databases.js";
import { globalDatabasePath, stateDatabasePath } from "../../src/bootstrap/paths.js";
import { BuildCoordinator, type BuildTaskExecutor } from "../../src/execution/build-coordinator.js";
import { knownFailing } from "../../src/execution/known-failing.js";
import { missingWiring, wireSharedFiles, type WiringEntry } from "../../src/execution/merge-agent.js";
import { createModelGateway } from "../../src/models/model-gateway.js";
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

const NAV = 'export const links = [{ href: "/", label: "Home" }];\n';
const link = (page: string, label: string): string => `{ href: "${page}", label: "${label}" }`;
const nav = (...entries: string[]): string => `export const links = [{ href: "/", label: "Home" }, ${entries.join(", ")}];\n`;
const fn = (name: string): string => `export function ${name}(value: string): string {\n  return \`${name}:\${value}\`;\n}\n`;

const MENU = 'import { links } from "./nav";\nexport function first(): string {\n  return links[0]!.label;\n}\n';
const NEEDS: WiringEntry[] = [
  { featureId: "feat-books", kind: "nav", path: "/books", symbol: "", files: ["src/features/books.ts"] },
  { featureId: "feat-lists", kind: "nav", path: "/lists", symbol: "", files: ["src/features/lists.ts"] },
];

/** A repository where both features are already merged on harness/integration; `edit` plays the wiring agent. */
async function wire(needs: readonly WiringEntry[], edit: (worktree: string) => void, moreChecks: Readonly<Record<string, object>> = {}, moreFiles: Readonly<Record<string, string>> = {}) {
  const profileDir = tempProfile("ef-wire-prof-");
  const workspaceDir = tempProfile("ef-wire-ws-");
  cleanup.push(profileDir, workspaceDir);
  const opened = openHarnessDatabases(globalDatabasePath(profileDir), stateDatabasePath(profileDir), "test");
  const manager = new ProjectRuntimeManager({ profileDir, broker: opened.broker });
  try {
    const runtime = await manager.createProject({ workspaceDir, title: "Wiring" });
    const root = runtime.workspaceDir;
    const git = (...args: string[]) =>
      spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@local", "-c", "core.autocrlf=false", ...args], { cwd: root, encoding: "utf8", windowsHide: true });
    if (!fs.existsSync(path.join(root, ".git"))) git("init", "-q");
    for (const [file, text] of Object.entries({ "src/nav.ts": NAV, "src/features/books.ts": fn("books"), "src/features/lists.ts": fn("lists"), "src/menu.ts": MENU, ...moreFiles })) {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.writeFileSync(path.join(root, file), text);
    }
    git("add", "src");
    git("commit", "-q", "-m", "both features");
    git("branch", "-f", "harness/integration", "HEAD");
    seedMultiFeatureProject(
      runtime.stateDb,
      ["books", "lists"].map((name) => ({
        featureId: `feat-${name}`,
        taskId: `task-${name}`,
        title: `Add ${name}`,
        state: "ACCEPTED",
        writeScope: [`src/features/${name}.ts`],
        check: { checkId: `check-${name}`, entryPoint: `src/features/${name}.ts`, exportName: name, input: "x", expected: `${name}:x` },
      })),
    );
    runtime.stateDb.setMeta("sandbox_run_unsandboxed", "true");
    const requirement = (runtime.stateDb.writer.prepare("SELECT dst FROM edges WHERE src = 'check-books' AND type = 'verifies'").all([])[0] as { dst: string }).dst;
    for (const [id, fields] of Object.entries(moreChecks)) {
      runtime.stateDb.writer
        .prepare(
          `INSERT INTO nodes(id, kind, version, content_hash, title, text, fields, status, change_set, created_rev, updated_rev)
           SELECT ?, 'check', 1, ?, ?, '', ?, 'active', change_set, created_rev, updated_rev FROM nodes WHERE id = 'check-books'`,
        )
        .run([id, id, id, JSON.stringify({ visibility: "visible", feature: "feat-books", verifies: [requirement], ...fields })]);
    }

    const calls: string[] = [];
    const taskExecutor: BuildTaskExecutor = async ({ worktreePath, writeScope, brief }) => {
      calls.push(brief);
      expect(writeScope).toEqual(["src/nav.ts", ...Object.keys(moreFiles)]);
      edit(worktreePath);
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
    coordinator.runOptions = { taskExecutor };
    const workspace = new GitWorkspace(root, path.join(profileDir, "slots"));
    const sha = await wireSharedFiles(coordinator, runtime, workspace, needs, ["feat-books", "feat-lists"]);
    return { sha, calls, events, knownFailing: knownFailing(runtime.stateDb), landed: git("show", "harness/integration:src/nav.ts").stdout };
  } finally {
    manager.close();
    opened.broker.close();
    opened.project.close();
    opened.telemetry.close();
  }
}

const writeNav = (text: string) => (worktree: string) => fs.writeFileSync(path.join(worktree, "src/nav.ts"), text);

describe("wiring the shared files", () => {
  it("puts both features' pages in the menu", async () => {
    const result = await wire(NEEDS, writeNav(nav(link("/books", "Books"), link("/lists", "Lists"))));

    expect(result.sha).not.toBeNull();
    expect(result.calls).toHaveLength(1);
    expect(result.calls[0]).toContain("nav at /books");
    expect(result.landed).toContain('"/books"');
    expect(result.landed).toContain('"/lists"');
    expect(result.landed).toContain('"/"');
  }, 300_000);

  it("sees the server addresses the last task connected in the server file, and asks for the pages only", async () => {
    const api: WiringEntry = { featureId: "feat-books", kind: "route", path: "/api/books/:id", symbol: "PATCH", files: ["src/features/books.ts"] };
    const server = 'import { books as changeBook } from "./features/books";\nexport const handle = (id: string): string => changeBook(id);\n';
    const result = await wire([...NEEDS, api], writeNav(nav(link("/books", "Books"), link("/lists", "Lists"))), {}, { "src/server.ts": server });

    expect(result.sha).not.toBeNull();
    expect(result.calls).toHaveLength(1);
    expect(result.calls[0]).toContain("nav at /books");
    expect(result.calls[0]).not.toContain("/api/books");
  }, 300_000);

  it("rejects an answer that leaves the first feature's page out, and asks the developer", async () => {
    const result = await wire(NEEDS, writeNav(nav(link("/lists", "Lists"))));

    expect(result.sha).toBeNull();
    expect(result.calls).toHaveLength(2);
    expect(result.calls[1]).toContain("still not connected: nav /books (feat-books)");
    expect(result.landed.trim()).toBe(NAV.trim());
    expect(result.events.filter((event) => event.type === "build.wiring_rejected")).toHaveLength(2);
  }, 300_000);

  it("is not stopped by a page check, which needs the running app, or by an example that failed before", async () => {
    const result = await wire(NEEDS, writeNav(nav(link("/books", "Books"), link("/lists", "Lists"))), {
      "check-page": { kind: "ui", entry_point: "/ role=main[name=Books]", input: "", expected: "No books yet" },
      "check-wrong": { kind: "unit", entry_point: "src/features/books.ts", export: "books", input: "x", expected: "never:x" },
    });

    expect(result.sha).not.toBeNull();
    expect(result.knownFailing).toEqual(["books"]);
  }, 300_000);

  it("is stopped by a check that held before", async () => {
    const result = await wire(NEEDS, writeNav(nav(link("/books", "Books"), link("/lists", "Lists")).replaceAll("Home", "Start")), {
      "check-nav": { kind: "unit", entry_point: "src/menu.ts", export: "first", input: "", expected: "Home" },
    });

    expect(result.sha).toBeNull();
    expect(result.calls[1]).toContain("check check-nav of Add books fails after the merge");
  }, 300_000);

  it("rejects an answer that drops a page that was already there", async () => {
    const result = await wire(NEEDS, writeNav(`export const links = [${link("/books", "Books")}, ${link("/lists", "Lists")}];\n`));

    expect(result.sha).toBeNull();
    expect(result.calls[1]).toContain("lost the page /");
  }, 300_000);

  it("calls no model when nothing needs connecting", async () => {
    const result = await wire([], writeNav("broken"));
    expect(result).toMatchObject({ sha: null, calls: [] });
  }, 120_000);

  it("reads what is already connected", () => {
    expect(missingWiring(nav(link("/books", "Books")), NEEDS).map((need) => need.path)).toEqual(["/lists"]);
    expect(missingWiring("import { Theme } from './theme';\n<Theme>", [{ kind: "provider", path: "src/theme", symbol: "Theme" }])).toEqual([]);
    expect(missingWiring("const ThemeToggle = 1;", [{ kind: "provider", path: "src/theme", symbol: "Theme" }])).toHaveLength(1);
  });

  it("a page that is imported from its own file and used is connected, whatever it is called there", () => {
    const need = { kind: "route" as const, path: "/", symbol: "TaskScreen", files: ["src/web/root-page.tsx"] };
    const app = (head: string, body: string): string => `${head}\nexport function App() { const hash = "#/"; ${body} }`;
    expect(missingWiring(app('import RootPage from "./web/root-page";', "return <RootPage />;"), [need])).toEqual([]);
    expect(missingWiring(app('import { Screen as Page } from "@/web/root-page.js";', "return <Page />;"), [need])).toEqual([]);
    expect(missingWiring(app("", 'const Page = lazy(() => import("./web/root-page")); return <Page />;'), [need])).toEqual([]);
    expect(missingWiring(app("", "return <main />;"), [need])).toHaveLength(1);
    expect(missingWiring(app('import RootPage from "./web/root-page";', "return <main />;"), [need])).toHaveLength(1);
    expect(missingWiring(app('import RootPage from "./other/page";', "return <RootPage />;"), [need])).toHaveLength(1);
  });
});
