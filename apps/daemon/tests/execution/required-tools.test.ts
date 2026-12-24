// covers: launch blockers B2 and B3 — a missing tool is told before a build, the app's own tools go first on the PATH,
// and the boot check is skipped only while the packages are missing
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { selfCheck, type DiagnosticsContext } from "../../src/diagnostics/diagnostics-rpc.js";
import { runLayerBAudit } from "../../src/execution/build-coordinator-final-audit.js";
import { preflightBuild } from "../../src/execution/build-preflight.js";
import { CREDENTIAL_SERVICE_HELP, credentialProblem, findTool, missingTools, useBundledTools } from "../../src/execution/required-tools.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function folder(files: Record<string, string> = {}): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-tools-"));
  roots.push(root);
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), text);
  }
  return root;
}

const onPath = (...files: string[]): NodeJS.ProcessEnv => ({ Path: folder(Object.fromEntries(files.map((file) => [file, ""]))) });

describe("tools a build needs", () => {
  it("names each missing tool and what to do, for the package manager this project uses", () => {
    const project = folder();
    expect(missingTools(project, onPath("git.exe", "pnpm.cmd"), "win32")).toBeNull();
    const none = missingTools(project, onPath(), "win32")!;
    expect(none).toContain("https://git-scm.com/download/win");
    expect(none).toContain("npm install -g pnpm");
    const npmProject = folder({ "package-lock.json": "{}" });
    expect(missingTools(npmProject, onPath("git.exe", "pnpm.cmd"), "win32")).toContain("npm is not installed");
    expect(missingTools(folder({ "yarn.lock": "" }), onPath("git.exe"), "win32")).toBeNull();
  });

  it("stops the build before anything else is tried", async () => {
    const roomy = { freeDiskBytes: () => 50 * 1024 ** 3, freeMemoryBytes: () => 8 * 1024 ** 3, lockDir: folder() };
    await expect(preflightBuild(folder(), { ...roomy, toolCheck: () => "Git is not installed." })).rejects.toMatchObject({ action: "install_tools", message: "Git is not installed." });
    await expect(preflightBuild(folder(), { ...roomy, toolCheck: () => null, credentialCheck: async () => CREDENTIAL_SERVICE_HELP })).rejects.toMatchObject({ action: "install_tools" });
  });

  it("reports a Credential Manager only when it is stopped and really does not answer", async () => {
    const broken = Object.assign(new Error("no"), { code: "dpapi_bridge" });
    const probe = async () => Promise.reject(broken);
    expect(await credentialProblem("v", { platform: "win32", serviceStopped: async () => true, probe })).toBe(CREDENTIAL_SERVICE_HELP);
    expect(await credentialProblem("v", { platform: "win32", serviceStopped: async () => true, probe: async () => null })).toBeNull();
    expect(await credentialProblem("v", { platform: "win32", serviceStopped: async () => false, probe })).toBeNull();
    expect(await credentialProblem("v", { platform: "linux", serviceStopped: async () => true, probe })).toBeNull();
  });

  it("puts the installed app's own tools first, and does nothing in a run from source", () => {
    const root = folder({ "node.exe": "", "tools/git/cmd/git.exe": "", "tools/npm/npm.cmd": "", "tools/pnpm/pnpm.cmd": "" });
    const env: NodeJS.ProcessEnv = { Path: "C:\\Windows\\System32" };
    expect(useBundledTools(root, env)).toHaveLength(4);
    expect(env.Path!.endsWith(`${path.delimiter}C:\\Windows\\System32`)).toBe(true);
    for (const tool of ["git", "npm", "pnpm"] as const) expect(findTool(tool, env, "win32")?.startsWith(root)).toBe(true);
    const source = { Path: "x" };
    expect(useBundledTools(folder(), source)).toEqual([]);
    expect(source.Path).toBe("x");
  });

  it("self-check reports Git, npm and pnpm", async () => {
    const root = folder();
    const ctx: DiagnosticsContext = {
      profileDir: root,
      logFile: path.join(root, "log"),
      stateDbPath: path.join(root, "a.db"),
      globalDbPath: path.join(root, "b.db"),
      telemetryPath: path.join(root, "c.db"),
      pipeRoundTrip: async () => 1,
      appVersion: "0",
      token: "t",
    };
    const report = await selfCheck(ctx, {
      minGit: { version: () => "2.50.0" },
      packageManagers: { find: () => ({ npm: true, pnpm: false }) },
      dpapi: { unlock: () => ({ ok: true, detail: "ok" }) },
      leases: { leases: () => [] },
    });
    const managers = report.checks.find((check) => check.id === "package-managers")!;
    expect(managers).toMatchObject({ status: "fail", detail: "pnpm not found" });
    expect(managers.fix[0]).toContain("npm install -g pnpm");
  });
});

describe("boot check", () => {
  it("is skipped while the packages are missing, and starts the app once they are there", async () => {
    const app = folder({ "package.json": JSON.stringify({ dependencies: { left: "1" } }), "index.html": "<p>hi</p>", ".ef/project.yaml": "framework: node\n" });
    const visited: string[] = [];
    const options = { finalAuditPorts: { browser: { inspect: async (request: { url: string }) => (visited.push(request.url), {}) } } };
    const run = () =>
      runLayerBAudit({} as never, { saveCheck: () => undefined } as never, "run", "web_saas", options as never, { checkoutPath: app, dataDir: folder(), checks: [] });

    expect((await run()).summary).toMatchObject({ ran: false, reason: expect.stringContaining("packages are not installed") });
    fs.mkdirSync(path.join(app, "node_modules"));
    expect((await run()).summary.ran).toBe(true);
    expect(visited[0]).toContain("http://127.0.0.1:");
  });
});
