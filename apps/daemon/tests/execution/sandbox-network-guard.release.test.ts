// covers: AREA-EXEC — where no sandbox can block the internet, a build starts only after the developer allows it
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir, fakeProbe, inProcessDaemon, type TestDaemon } from "@ef-harness/test-kit";
import { initRepo, commit } from "./landing-repo.js";

type Reach = { projectRuntime: { activeProject(): { stateDb: { writer: { run(sql: string): void } } } } };

/** Approving needs a plan: one task is enough here. Written through the daemon's own connection. */
function onePlannedTask(daemon: TestDaemon): void {
  const { writer } = (daemon.raw as unknown as Reach).projectRuntime.activeProject().stateDb;
  writer.run("INSERT INTO change_sets(id, rev, origin, author, created_at) VALUES ('CS-net', 9000, 'kernel', 'test', 0)");
  writer.run(
    `INSERT INTO nodes(id, kind, version, content_hash, title, text, fields, change_set, created_rev, updated_rev)
     VALUES ('net-task', 'task', 1, 'h-net', 'One task', '', '{"feature":"F1"}', 'CS-net', 9000, 9000)`,
  );
}

async function approvedProject(daemon: TestDaemon, name: string): Promise<void> {
  await daemon.hello();
  const repo = path.join(tempDir("ef-net"), name);
  fs.mkdirSync(repo, { recursive: true });
  initRepo(repo);
  commit(repo, { "README.md": "app\n" }, "start");
  await daemon.call("project.create", { workspaceDir: repo, title: name, inPlace: true });
  onePlannedTask(daemon);
  await daemon.call("plan.approveStart", { explicitStartBuildClick: true });
}

let calls = 0;
const start = (daemon: TestDaemon, crew?: string): Promise<{ started: boolean }> =>
  daemon.call("build.start", { op_id: `net-${String((calls += 1))}`, wait: false, ...(crew ? { crew } : {}) });

// These are about the internet question. A build now needs a model before it starts (N10), so each brings its own worker.
const WORKER = { buildRunOptions: { taskExecutor: async () => undefined } };

describe("a build and the network", () => {
  it("with no hardening tier: says the network is open, refuses until the developer allows it", async () => {
    const daemon = await inProcessDaemon({ sandboxProbe: fakeProbe("worktree"), simTask: false, ...WORKER });
    try {
      await approvedProject(daemon, "open");
      expect(await daemon.call("sandbox.status")).toMatchObject({ networkBlocked: false });
      await expect(start(daemon)).rejects.toThrow(/allow-internet/);

      expect(await daemon.call("project.setSandboxOptIn", { allowNetwork: true })).toMatchObject({ unsandboxedOptIn: true });

      expect((await start(daemon)).started).toBe(true);
    } finally {
      await daemon.close();
    }
  }, 120_000);

  it("`/build allow-internet` is the same yes", async () => {
    const daemon = await inProcessDaemon({ sandboxProbe: fakeProbe("worktree"), simTask: false, ...WORKER });
    try {
      await approvedProject(daemon, "word");
      expect((await start(daemon, "allow-internet")).started).toBe(true);
    } finally {
      await daemon.close();
    }
  }, 120_000);

  it("with a tier that blocks the network, nothing is asked", async () => {
    const daemon = await inProcessDaemon({ sandboxProbe: fakeProbe("D"), simTask: false, ...WORKER });
    try {
      await approvedProject(daemon, "blocked");
      expect(await daemon.call("sandbox.status")).toMatchObject({ networkBlocked: true });
      expect((await start(daemon)).started).toBe(true);
    } finally {
      await daemon.close();
    }
  }, 120_000);
});
