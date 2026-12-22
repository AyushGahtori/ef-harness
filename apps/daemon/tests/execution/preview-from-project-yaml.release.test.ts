// covers: AREA-PREVIEW — after a build, "Run it" starts the project's own dev server from .ef/project.yaml
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir, inProcessDaemon, type TestDaemon } from "@ef-harness/test-kit";
import type { GitWorkspace } from "@ef-harness/planner";
import type { BuildCoordinator } from "../../src/execution/build-coordinator.js";
import { prepareProject } from "../../src/execution/project-setup.js";
import type { ActiveProjectRuntime } from "../../src/project/project-runtime.js";
import { buildOnIntegration, commit, git, initRepo } from "./landing-repo.js";

const SERVER = (answer: string): string =>
  `const http = require("node:http");
const port = Number(process.env.PORT);
http.createServer((_request, response) => response.end(${JSON.stringify(answer)})).listen(port, "127.0.0.1", () => console.log("Local: http://127.0.0.1:" + port + "/"));
`;

/** What the build's last step does: writes .ef/project.yaml onto harness/integration. */
async function prepare(repo: string): Promise<string> {
  const meta = new Map<string, string>();
  const self = { opts: {}, emit: () => undefined, now: () => 0 } as unknown as BuildCoordinator;
  const runtime = { stateDb: { getMeta: (key: string) => meta.get(key), setMeta: (key: string, value: string) => meta.set(key, value) } } as unknown as ActiveProjectRuntime;
  await prepareProject(self, runtime, { repo } as GitWorkspace);
  return git(repo, "show", "harness/integration:.ef/project.yaml");
}

/** A real repository with a finished build waiting, opened in the daemon as the project. */
async function folderWithBuild(daemon: TestDaemon, name: string, build: Readonly<Record<string, string>>): Promise<string> {
  await daemon.hello();
  const repo = path.join(tempDir("ef-preview"), name);
  initRepo(repo);
  commit(repo, { "README.md": "app\n" }, "start");
  buildOnIntegration(repo, build);
  const opened = await daemon.call<{ project: { workspaceDir: string } }>("project.create", { workspaceDir: repo, title: name, inPlace: true });
  expect(path.resolve(opened.project.workspaceDir)).toBe(path.resolve(repo));
  return repo;
}

const appFiles = (answer: string): Record<string, string> => ({
  "package.json": `${JSON.stringify({ name: "built-app", private: true, scripts: { dev: "node server.js" } }, null, 2)}\n`,
  "server.js": SERVER(answer),
});

async function start(daemon: TestDaemon): Promise<{ state: string; url: string; worktreePath: string; reason?: string }> {
  return daemon.call("preview.start", {});
}

describe("preview.start with no command", () => {
  it("writes how to run the project, then starts it in the folder once the build is there", async () => {
    const daemon = await inProcessDaemon();
    try {
      const repo = await folderWithBuild(daemon, "landed", appFiles("hello from the build"));
      const yaml = await prepare(repo);
      expect(yaml).toContain("dev: pnpm run dev");
      expect(yaml).toContain("port: 3000");
      git(repo, "merge", "-q", "--ff-only", "harness/integration");

      const snapshot = await start(daemon);

      expect(snapshot.reason).toBeUndefined();
      expect(snapshot.state).toBe("running");
      expect(path.resolve(snapshot.worktreePath)).toBe(path.resolve(repo));
      expect(await (await fetch(snapshot.url)).text()).toBe("hello from the build");
      // Asking again returns the same server.
      expect((await start(daemon)).url).toBe(snapshot.url);
    } finally {
      await daemon.close();
    }
  }, 120_000);

  it("before landing, runs a separate copy of the build and leaves the folder as it was", async () => {
    const daemon = await inProcessDaemon();
    try {
      const repo = await folderWithBuild(daemon, "waiting", {
        ...appFiles("not landed yet"),
        // A command that is in no package.json script: only the project file knows it.
        "other.js": SERVER("started from the project file"),
        ".ef/project.yaml": "framework: node\npackageManager: pnpm\ndev: node other.js\nport: 3000\n",
      });

      const snapshot = await start(daemon);

      expect(snapshot.state).toBe("running");
      expect(path.resolve(snapshot.worktreePath)).not.toBe(path.resolve(repo));
      expect(await (await fetch(snapshot.url)).text()).toBe("started from the project file");
      expect(fs.existsSync(path.join(repo, "server.js"))).toBe(false);
      expect(git(repo, "status", "--porcelain", "--untracked-files=no")).toBe("");
    } finally {
      await daemon.close();
    }
  }, 120_000);

  it("a server that stops at once says why", async () => {
    const daemon = await inProcessDaemon();
    try {
      await folderWithBuild(daemon, "broken", { ".ef/project.yaml": "framework: node\npackageManager: pnpm\ndev: node missing-file.js\n" });
      const snapshot = await start(daemon);
      expect(snapshot.state).toBe("failed");
      expect(snapshot.reason).toContain("missing-file.js");
    } finally {
      await daemon.close();
    }
  }, 120_000);
});
