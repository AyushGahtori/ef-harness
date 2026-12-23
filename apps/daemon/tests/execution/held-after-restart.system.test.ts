// covers: AREA-EXECUTION — after a restart, a held task's button carries the build on without a separate Resume
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { uniquePipe } from "@ef-harness/test-kit/temp.js";
import { tempProfile } from "../bootstrap/support.js";
import { HarnessDaemon } from "../../src/bootstrap/daemon-server.js";
import { openHarnessDatabases } from "../../src/bootstrap/databases.js";
import { FrameCodec } from "../../src/bootstrap/frame-codec.js";
import { globalDatabasePath, sessionTokenPath, stateDatabasePath } from "../../src/bootstrap/paths.js";
import { readSessionToken } from "../../src/bootstrap/session-token.js";
import { ApprovalGateStore } from "../../src/pipeline/approval-gate.js";
import { ProjectRuntimeManager } from "../../src/project/project-runtime.js";
import { seedProjectWithWaveTasks } from "./execution-test-helpers.js";

interface Reply {
  readonly id: number;
  readonly result?: Record<string, unknown>;
  readonly error?: { readonly message: string };
}

describe("a reopened project with a build cut off", () => {
  it("takes Leave out as the Resume it is", async () => {
    const profileDir = tempProfile("held-profile");
    const workspaceDir = tempProfile("held-app");
    const opened = openHarnessDatabases(globalDatabasePath(profileDir), stateDatabasePath(profileDir), "test");
    try {
      const runtimes = new ProjectRuntimeManager({ profileDir, appVersion: "test", broker: opened.broker });
      const created = await runtimes.createProject({ workspaceDir, title: "Held" });
      seedProjectWithWaveTasks(created.stateDb, [
        { taskId: "task-auth", featureId: "feat-auth", title: "Sign in", state: "CODING" },
        { taskId: "task-billing", featureId: "feat-billing", title: "Invoices", state: "CODING" },
      ]);
      runtimes.setPhase("building");
      new ApprovalGateStore(created.stateDb).approveStart({ explicitStartBuildClick: true });
      runtimes.close();
    } finally {
      opened.broker.close();
      opened.project.close();
      opened.telemetry.close();
    }

    const pipePath = uniquePipe("ef-held");
    const daemon = new HarnessDaemon({
      profileDir,
      pipePath,
      daemonVersion: "test",
      sandboxTier: "off",
      idleMs: 60_000,
      handshakeMs: 5_000,
      simTask: false,
      simStepMs: 1,
      diffNote: "",
      largeDiffBytes: 1,
      probeOnStartup: false,
    });
    await daemon.start();
    const socket = net.connect(pipePath);
    try {
      const codec = new FrameCodec();
      const replies: Reply[] = [];
      socket.on("data", (chunk: Buffer) => {
        for (const frame of codec.push(chunk)) replies.push(JSON.parse(Buffer.from(frame.payload).toString("utf8")) as Reply);
      });
      let next = 0;
      const call = async (method: string, params: Record<string, unknown>): Promise<Reply> => {
        const id = (next += 1);
        socket.write(FrameCodec.encodeJson(Buffer.from(JSON.stringify({ jsonrpc: "2.0", id, method, op_id: `held-${String(id)}`, params }))));
        for (let tries = 0; tries < 1200; tries += 1) {
          const hit = replies.find((item) => item.id === id);
          if (hit) return hit;
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        throw new Error(`no reply to ${method}`);
      };
      await call("session.hello", { token: readSessionToken(sessionTokenPath(profileDir)), protocol: "1.1" });
      const open = await call("project.open", { workspaceDir });
      expect(JSON.stringify(open.result?.welcomeBack)).toContain("REENTRY_AWAITING_RESUME");

      // A Git folder that cannot be read refuses the build after the gate, so no build runs on in the test.
      fs.rmSync(path.join(workspaceDir, ".git"), { recursive: true, force: true });
      fs.writeFileSync(path.join(workspaceDir, ".git"), "not a repository");

      const left = await call("build.leaveOutTask", { taskId: "task-billing" });
      expect(left.error?.message).toBeUndefined();
      expect(left.result?.applied).toBe(true);
      expect(left.result?.resumed).toBe(false);
      expect(String(left.result?.message)).not.toContain("No-run-until-resume");
    } finally {
      socket.destroy();
      await daemon.shutdown("test");
      for (const dir of [profileDir, workspaceDir]) {
        try {
          fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        } catch {
          // Windows can keep the folder busy until this test process ends.
        }
      }
    }
  });
});
