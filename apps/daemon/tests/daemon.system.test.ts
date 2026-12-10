// covers: AREA-BOOT — one daemon: boot, the session token and the pipe refusals, the single-instance lock, sandbox status and shutdown
import type { ModelCompletionRequest } from "@ef-harness/discovery";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fakeProject, inProcessDaemon, uniquePipe, type TestDaemon } from "@ef-harness/test-kit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createModelGateway } from "../src/models/model-gateway.js";
import { readSessionToken } from "../src/bootstrap/session-token.js";
import { shutdownReceipt } from "./bootstrap/in-process.js";
import { PipeClient } from "./bootstrap/pipe-client.js";
import { buildDiscoveryCompletion } from "./chat/discovery-double.js";

const profile = fs.mkdtempSync(path.join(os.tmpdir(), "ef-daemon-system-"));
const pipe = uniquePipe("daemon-system");
let kit: TestDaemon;
let token = "";
let shutDown = false;

beforeAll(async () => {
  const gateway = createModelGateway({
    providerOverride: { provider: "openai", apiKey: "sk-test" },
    overrideAdapters: {
      discoveryPrimary: {
        async complete(request: ModelCompletionRequest) {
          return { text: buildDiscoveryCompletion(request.prompt) };
        },
      },
      discoveryStrongerReviewer: {
        async complete(request: ModelCompletionRequest) {
          return { text: buildDiscoveryCompletion(request.prompt) };
        },
      },
    },
  });
  kit = await inProcessDaemon({
    profileDir: profile,
    pipePath: pipe,
    modelGateway: gateway,
    probeOnStartup: false,
    simTask: false,
    simStepMs: 0,
    handshakeMs: 500,
    diffNote: "daemon system journey",
  });
  await kit.hello();
  token = readSessionToken(path.join(profile, "session.token"));
});

afterAll(async () => {
  if (!shutDown) await kit?.close().catch(() => undefined);
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe("one daemon, end to end", () => {
  it("1. boots, writes the ready file, and accepts the session token in hello", () => {
    const ready = JSON.parse(fs.readFileSync(path.join(profile, "harnessd.ready.json"), "utf8")) as { pid: number };
    expect(ready.pid).toBe(process.pid);
    expect(token.length).toBeGreaterThan(0);
  });

  it("2. refuses a wrong token and any call made before hello", async () => {
    await expect(PipeClient.connect(pipe, "not-the-token")).rejects.toThrow(/unauthorized/);
    const bare = await PipeClient.open(pipe);
    try {
      await expect(bare.request("snapshot.get", {})).rejects.toThrow();
    } finally {
      bare.close();
    }
  });

  it("3. records this process in the profile lock", () => {
    const record = JSON.parse(fs.readFileSync(path.join(profile, "daemon.lock"), "utf8")) as {
      pid: number;
      processStartTime: string;
    };
    expect(record.pid).toBe(process.pid);
    expect(record.processStartTime.length).toBeGreaterThan(0);
  });

  it("4. reports the sandbox isolation over the pipe after the startup probe", async () => {
    const workspaceDir = fakeProject("daemon-system-ws");
    const created = (await kit.call("project.create", {
      workspaceDir,
      title: "Horse Tinder",
      workItemId: "WI-horse",
    })) as { projectId?: string; project?: { projectId?: string } };
    expect(created.project?.projectId ?? created.projectId).toBeTruthy();

    const status = (await kit.call("sandbox.status", {})) as { isolation: string; guard: string };
    expect(status.isolation).toBe("worktree");
    expect(typeof status.guard).toBe("string");
  });

  it("5. acknowledges daemon.shutdown and writes the shutdown receipt", async () => {
    const reply = await kit.call("daemon.shutdown", { op_id: `stop-system-${String(process.pid)}` });
    expect(reply).toBeDefined();
    shutDown = true;
    const receiptFile = path.join(profile, "harnessd.shutdown.json");
    let seen = fs.existsSync(receiptFile);
    for (let attempt = 0; attempt < 80 && !seen; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      seen = fs.existsSync(receiptFile);
    }
    expect(seen).toBe(true);
    const receipt = shutdownReceipt(profile);
    expect(receipt.reason).toBe("rpc");
  });
});
