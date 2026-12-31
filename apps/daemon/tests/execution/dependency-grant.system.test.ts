// covers: AREA-EXEC — harness.request_dependency installs inside the attempt; parallel additions merge as a union
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { mergePackageManifests } from "@ef-harness/integrator";
import { GitWorkspace } from "@ef-harness/planner";
import { openHarnessDatabases } from "../../src/bootstrap/databases.js";
import { globalDatabasePath, stateDatabasePath } from "../../src/bootstrap/paths.js";
import { composeAttemptBase } from "../../src/execution/attempt-base.js";
import { grantDependency, grantedManifests, readGrants, registerDependencyHost } from "../../src/execution/dependency-grant.js";
import { recordDependencyRequest } from "../../src/execution/worker-tools.js";
import { assertNothingOpenIn, tempProfile } from "../bootstrap/support.js";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

const run = (repo: string, ...args: string[]): string =>
  execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@local.invalid", "-c", "core.autocrlf=false", ...args], { encoding: "utf8" }).trim();

const MANIFEST = '{\n    "name": "app",\n    "scripts": { "test": "node --test" },\n    "dependencies": {\n        "zod": "^3.0.0"\n    }\n}\n';

function project(options: { allowed?: boolean; fail?: string; delayMs?: number } = {}) {
  const dir = tempProfile("ef-grant-");
  const repo = path.join(dir, "repo");
  fs.mkdirSync(repo);
  run(repo, "init", "-q", "-b", "main");
  fs.writeFileSync(path.join(repo, "package.json"), MANIFEST);
  fs.writeFileSync(path.join(repo, ".gitignore"), "node_modules/\n");
  run(repo, "add", "-A");
  run(repo, "commit", "-qm", "start");
  fs.mkdirSync(path.join(repo, "node_modules", "zod"), { recursive: true });
  fs.writeFileSync(path.join(repo, "node_modules", "zod", "package.json"), '{"version":"3.4.0"}');

  const opened = openHarnessDatabases(globalDatabasePath(dir), stateDatabasePath(dir), "test");
  const stateDb = opened.project;
  if (options.allowed !== false) stateDb.setMeta("package_install", "allowed");
  const events: { type: string; payload: Record<string, unknown> }[] = [];
  const installs = { running: 0, most: 0, stages: [] as string[] };
  const git = new GitWorkspace(repo, path.join(dir, "slots"), {
    storeRoot: path.join(dir, "store"),
    capacity: () => 0,
    protect: async () => undefined,
    // Stands for the package manager: each listed package appears in node_modules.
    install: async (_manager, stage) => {
      installs.running += 1;
      installs.most = Math.max(installs.most, installs.running);
      installs.stages.push(stage);
      await new Promise((resolve) => setTimeout(resolve, options.delayMs ?? 0));
      installs.running -= 1;
      const pkg = JSON.parse(fs.readFileSync(path.join(stage, "package.json"), "utf8")) as { dependencies?: object; devDependencies?: object };
      for (const name of Object.keys({ ...pkg.dependencies, ...pkg.devDependencies })) {
        const target = path.join(stage, "node_modules", ...name.split("/"));
        fs.mkdirSync(target, { recursive: true });
        fs.writeFileSync(path.join(target, "package.json"), JSON.stringify({ version: "3.4.0" }));
      }
    },
  });
  const self = {
    emit: (batch: typeof events) => events.push(...batch),
    now: () => 1000,
    opts: {
      lockfileRunner: async (_manager: string, stage: string) => {
        if (options.fail !== undefined) throw new Error(options.fail);
        fs.writeFileSync(path.join(stage, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n\nimporters: {}\n");
      },
    },
  };
  registerDependencyHost(self as never, { stateDb, stateDbPath: stateDatabasePath(dir) } as never);
  cleanups.push(() => {
    opened.broker.close();
    opened.project.close();
    opened.telemetry.close();
    opened.readers.closeAll();
    assertNothingOpenIn(dir);
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  const ask = (packageName: string, more: { version?: string; dev?: boolean; attemptId?: string } = {}) =>
    grantDependency(
      { stateDb, git, worktreePath: repo, taskId: "T1", attemptId: more.attemptId ?? "att-T1-1", writeScope: ["src/a.ts"] },
      { packageName, reason: "needed", ...(more.version === undefined ? {} : { version: more.version }), ...(more.dev ? { dev: true } : {}) },
      recordDependencyRequest,
    );
  const manifest = () => fs.readFileSync(path.join(repo, "package.json"), "utf8");
  return { repo, stateDb, events, installs, ask, manifest };
}

const inbox = (stateDb: ReturnType<typeof project>["stateDb"]) =>
  stateDb.writer.prepare("SELECT id, kind, subject FROM inbox_items ORDER BY id").all([]) as { id: string; kind: string; subject: string }[];

describe("harness.request_dependency", () => {
  it("installs, edits package.json in its own style, and lets exactly that change past the scope check", async () => {
    const p = project();
    const answer = await p.ask("lucide-react");
    expect(answer).toMatchObject({ ok: true, summary: "dependency_installed:lucide-react" });
    expect(answer.message).toContain("lucide-react@3.4.0");
    expect(answer.message).toContain("do not edit it");
    expect(p.manifest()).toBe(
      '{\n    "name": "app",\n    "scripts": {\n        "test": "node --test"\n    },\n    "dependencies": {\n        "lucide-react": "^3.4.0",\n        "zod": "^3.0.0"\n    }\n}\n',
    );
    expect(fs.existsSync(path.join(p.repo, "node_modules", "lucide-react", "package.json"))).toBe(true);
    // Installed from a folder of its own, and the lockfile is not the task's change.
    expect(p.installs.stages[0]).not.toBe(p.repo);
    expect(fs.existsSync(path.join(p.repo, "pnpm-lock.yaml"))).toBe(false);
    expect(p.events.map((event) => [event.type, event.payload.phase])).toEqual([
      ["build.install_started", "task_request"],
      ["build.install_completed", "task_request"],
    ]);
    expect(inbox(p.stateDb)).toMatchObject([{ kind: "fyi", subject: "Packages added by T1: lucide-react@^3.4.0" }]);

    const base = run(p.repo, "rev-parse", "HEAD");
    run(p.repo, "commit", "-qam", "task");
    const head = run(p.repo, "rev-parse", "HEAD");
    expect(await grantedManifests(p.stateDb, p.repo, base, head, ["T1"])).toEqual(["package.json"]);
    expect(await grantedManifests(p.stateDb, p.repo, base, head, ["T2"])).toEqual([]);
    fs.writeFileSync(path.join(p.repo, "package.json"), p.manifest().replace("node --test", "true"));
    run(p.repo, "commit", "-qam", "sneaks in a script change");
    expect(await grantedManifests(p.stateDb, p.repo, base, run(p.repo, "rev-parse", "HEAD"), ["T1"])).toEqual([]);
  });

  it("says when a package is already there, and refuses bad names, ranges, lookalikes and merge jobs", async () => {
    const p = project();
    expect(await p.ask("zod")).toMatchObject({ ok: false, summary: "dependency_already_installed", message: expect.stringContaining("3.4.0") });
    expect(await p.ask("Bad Name")).toMatchObject({ ok: false, summary: "invalid_dependency_request" });
    expect(await p.ask("chalk", { version: "git+https://example.invalid/x.git" })).toMatchObject({ ok: false, summary: "invalid_dependency_request" });
    expect(await p.ask("chalk", { version: "file:../x" })).toMatchObject({ ok: false });
    expect(await p.ask("expresss")).toMatchObject({ ok: false, message: expect.stringContaining("express") });
    expect(await p.ask("chalk", { attemptId: "att-merge-1" })).toMatchObject({ ok: false, summary: "dependency_refused" });
    expect(p.manifest()).toBe(MANIFEST);
    expect(p.installs.stages).toEqual([]);
  });

  it("only records the request while installs are not allowed", async () => {
    const p = project({ allowed: false });
    const answer = await p.ask("chalk");
    expect(answer.message).toContain("recorded for the owner");
    expect(p.manifest()).toBe(MANIFEST);
    expect(p.installs.stages).toEqual([]);
    expect(inbox(p.stateDb).map((item) => item.kind).sort()).toEqual(["approval", "question"]);
  });

  it("leaves package.json byte for byte when the install fails", async () => {
    const p = project({ fail: "ERR_PNPM_NO_MATCHING_VERSION" });
    const answer = await p.ask("chalk", { version: "^99.0.0" });
    expect(answer).toMatchObject({ ok: false, summary: "dependency_install_failed", message: expect.stringContaining("ERR_PNPM_NO_MATCHING_VERSION") });
    expect(p.manifest()).toBe(MANIFEST);
    expect(readGrants(p.stateDb, "T1")).toEqual([]);
    expect(p.events.at(-1)).toMatchObject({ type: "build.install_completed", payload: { ok: false } });
    expect(fs.existsSync(path.join(p.repo, "node_modules", "zod", "package.json"))).toBe(true);
  });

  it("runs two grants one after the other, keeps both, and stops a task after five", async () => {
    const p = project({ delayMs: 30 });
    await Promise.all([p.ask("chalk"), p.ask("vitest", { dev: true })]);
    expect(p.installs.most).toBe(1);
    expect(JSON.parse(p.manifest())).toMatchObject({ dependencies: { chalk: "^3.4.0", zod: "^3.0.0" }, devDependencies: { vitest: "^3.4.0" } });
    for (const name of ["express", "react", "lodash"]) expect((await p.ask(name)).ok).toBe(true);
    expect(await p.ask("axios")).toMatchObject({ ok: false, message: expect.stringContaining("already added 5") });
  });
});

describe("two tasks that each add a package", () => {
  const app = (dependencies: Record<string, string>) => `${JSON.stringify({ name: "app", dependencies }, null, 2)}\n`;

  it("compose into one package.json without a model; other differences stay a conflict", async () => {
    const dir = tempProfile("ef-union-");
    cleanups.push(() => {
      assertNothingOpenIn(dir);
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    });
    const commit = (branch: string, from: string, text: string) => {
      run(dir, "checkout", "-q", "-B", branch, from);
      fs.writeFileSync(path.join(dir, "package.json"), text);
      run(dir, "add", "-A");
      run(dir, "commit", "-qm", branch);
    };
    run(dir, "init", "-q", "-b", "main");
    fs.writeFileSync(path.join(dir, "package.json"), app({ zod: "^3.0.0" }));
    run(dir, "add", "-A");
    run(dir, "commit", "-qm", "start");
    commit("harness/integration", "main", app({ chalk: "^5.0.0", zod: "^3.0.0" }));
    commit("harness/f/A", "main", app({ axios: "^1.0.0", zod: "^3.0.0" }));
    commit("harness/f/B", "main", `${JSON.stringify({ name: "other", dependencies: { axios: "^1.0.0" } }, null, 2)}\n`);
    commit("harness/integration", "harness/integration", app({ chalk: "^5.0.0", zod: "^3.0.0" }).replace('"app"', '"app2"'));

    const joined = await composeAttemptBase({ repo: dir, featureId: "A", dependencyFeatureIds: [] });
    expect(joined.ok).toBe(true);
    expect(JSON.parse(run(dir, "show", `${joined.ok ? joined.sha : ""}:package.json`))).toEqual({
      name: "app2",
      dependencies: { axios: "^1.0.0", chalk: "^5.0.0", zod: "^3.0.0" },
    });
    // Both renamed the app: that is for the merge agent.
    expect(await composeAttemptBase({ repo: dir, featureId: "B", dependencyFeatureIds: [] })).toMatchObject({ ok: false });
  });

  it("keeps the higher minimum when both added one package with ranges that do not overlap", () => {
    const merged = mergePackageManifests(app({}), app({ chalk: "^4.1.0" }), app({ chalk: "^5.0.0" }));
    expect(merged.ok && JSON.parse(merged.text).dependencies).toEqual({ chalk: "^5.0.0" });
  });
});
