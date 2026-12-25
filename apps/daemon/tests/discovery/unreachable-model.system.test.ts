// covers: a model that cannot be reached is tried for one step only, and the person is told (offline, provider down)
import fs from "node:fs";
import path from "node:path";
import { closeOpenProjectStateDbs } from "@ef-harness/db";
import { uniquePipe } from "@ef-harness/test-kit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHarnessDaemon, type HarnessDaemon } from "../../src/bootstrap/daemon-server.js";
import { readSessionToken } from "../../src/bootstrap/session-token.js";
import { createModelGateway, ModelGateway } from "../../src/models/model-gateway.js";
import { PipeClient } from "../bootstrap/pipe-client.js";
import { tempProfile } from "../bootstrap/support.js";

vi.setConfig({ testTimeout: 120_000 });

const cleanup: string[] = [];
let running: { daemon: HarnessDaemon; client: PipeClient } | null = null;
afterEach(async () => {
  vi.restoreAllMocks();
  await running?.client.close();
  await running?.daemon.shutdown("test");
  running = null;
  closeOpenProjectStateDbs();
  for (const dir of cleanup.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
    } catch {
      // A file Windows still holds is left in the temp folder.
    }
  }
});

describe("a model that cannot be reached", () => {
  it("says so when the model's answers are empty, instead of only asking the same question again", async () => {
    const empty = { complete: async () => ({ text: "" }) };
    const profileDir = tempProfile("ef-empty-prof-");
    const folder = tempProfile("ef-empty-ws-");
    cleanup.push(profileDir, folder);
    const pipePath = uniquePipe("ef-empty");
    const modelGateway = createModelGateway({ providerOverride: { provider: "openai", apiKey: "sk-test" }, overrideAdapters: { discoveryPrimary: empty, discoveryStrongerReviewer: empty } });
    const daemon = createHarnessDaemon({ profileDir, pipePath, daemonVersion: "0.0.0", sandboxTier: "B", idleMs: 0, handshakeMs: 2_000, simTask: false, simStepMs: 0, diffNote: "unused", largeDiffBytes: 0, modelGateway });
    await daemon.start();
    const client = await PipeClient.connect(pipePath, readSessionToken(path.join(profileDir, "session.token")));
    running = { daemon, client };
    await client.request("project.create", { workspaceDir: folder, title: "Empty" });

    const result = (await client.request("chat.send", { text: "Build a task tracker for my team of three" })) as { reply: string };

    expect(result.reply).toContain("gave no answer I could use");
  });

  it("is not asked again for the later steps of the same message, and the reply says so", async () => {
    // As if a key were saved: this PC's vault is not needed to make the calls fail.
    vi.spyOn(ModelGateway.prototype as unknown as { resolveCredentials: () => Promise<void> }, "resolveCredentials").mockResolvedValue();
    vi.spyOn(ModelGateway.prototype, "routingSummary").mockReturnValue({ configured: true } as ReturnType<ModelGateway["routingSummary"]>);
    const asked = vi.spyOn(ModelGateway.prototype, "completeRoleTurn").mockRejectedValue(new Error("fetch failed"));
    const profileDir = tempProfile("ef-offline-prof-");
    const folder = tempProfile("ef-offline-ws-");
    cleanup.push(profileDir, folder);
    const pipePath = uniquePipe("ef-offline");
    const daemon = createHarnessDaemon({
      profileDir,
      pipePath,
      daemonVersion: "0.0.0",
      sandboxTier: "B",
      idleMs: 0,
      handshakeMs: 2_000,
      simTask: false,
      simStepMs: 0,
      diffNote: "unused",
      largeDiffBytes: 0,
    });
    await daemon.start();
    const client = await PipeClient.connect(pipePath, readSessionToken(path.join(profileDir, "session.token")));
    running = { daemon, client };
    await client.request("project.create", { workspaceDir: folder, title: "Offline" });

    const result = (await client.request("chat.send", { text: "Build a task tracker" })) as { reply: string };

    expect(result.reply).toContain("EF could not reach your AI connection");
    expect(asked).toHaveBeenCalledTimes(1);
  });
});
