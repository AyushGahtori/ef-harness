// covers: AREA-BOOT — S2: the last project is reopened only after the backend has answered, not before it listens
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { inProcessDaemon, type TestDaemon } from "@ef-harness/test-kit";
import { afterEach, describe, expect, it } from "vitest";
import { ensureDaemonBundle } from "../../../../packages/test-kit/src/daemon-bundle.js";

const dirs: string[] = [];
const daemons: TestDaemon[] = [];

afterEach(async () => {
  for (const daemon of daemons.splice(0)) await daemon.close().catch(() => undefined);
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

async function boot(profile: string): Promise<TestDaemon> {
  await ensureDaemonBundle();
  const daemon = await inProcessDaemon({ profileDir: profile, probeOnStartup: false, simTask: false, handshakeMs: 2_000 });
  daemons.push(daemon);
  return daemon;
}

function openIds(daemon: TestDaemon): readonly string[] {
  const raw = daemon.raw as unknown as { projectRuntime: { openProjectIds(): readonly string[] } };
  return raw.projectRuntime.openProjectIds();
}

describe("startup order", () => {
  it("is listening before the last project is opened, and opens it once a client says hello", async () => {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), "ef-recovery-order-"));
    dirs.push(profile);
    const workspaceDir = path.join(profile, "workspaces", "demo");
    fs.mkdirSync(workspaceDir, { recursive: true });
    const first = await boot(profile);
    await first.hello();
    const created = (await first.call("project.create", { workspaceDir, title: "Demo", workItemId: "WI-S2" })) as {
      project: { projectId: string };
    };
    await first.close();
    daemons.length = 0;

    const second = await boot(profile);
    expect(openIds(second)).toEqual([]);
    await second.hello();
    await second.call("daemon.status", {});
    expect(openIds(second)).toContain(created.project.projectId);
  });
});
