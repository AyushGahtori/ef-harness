// covers: AREA-BOOT — without internet the backend starts, answers, and says in plain words what does not work
import fs from "node:fs";
import path from "node:path";
import { closeOpenProjectStateDbs } from "@ef-harness/db";
import { uniquePipe } from "@ef-harness/test-kit";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createHarnessDaemon, type HarnessDaemon } from "../../src/bootstrap/daemon-server.js";
import { plainError } from "../../src/bootstrap/plain-error.js";
import { readSessionToken } from "../../src/bootstrap/session-token.js";
import { ModelGateway } from "../../src/models/model-gateway.js";
import { PipeClient } from "./pipe-client.js";
import { tempProfile } from "./support.js";

const cleanup: string[] = [];
const refused: string[] = [];
let daemon: HarnessDaemon;
let client: PipeClient;

beforeAll(async () => {
  const real = globalThis.fetch;
  // Every address outside this computer refuses the connection, as without a network.
  vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (/^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])[:/]/.test(url)) return real(input, init);
    refused.push(url);
    return Promise.reject(new TypeError("fetch failed", { cause: new Error("connect ECONNREFUSED") }));
  });
  // As if a key were saved.
  vi.spyOn(ModelGateway.prototype as unknown as { resolveCredentials: () => Promise<void> }, "resolveCredentials").mockResolvedValue();
  vi.spyOn(ModelGateway.prototype, "routingSummary").mockReturnValue({ configured: true } as ReturnType<ModelGateway["routingSummary"]>);
  vi.spyOn(ModelGateway.prototype, "completeRoleTurn").mockRejectedValue(new TypeError("fetch failed"));
  const profileDir = tempProfile("ef-nonet-prof-");
  cleanup.push(profileDir);
  const pipePath = uniquePipe("ef-nonet");
  daemon = createHarnessDaemon({ profileDir, pipePath, daemonVersion: "0.0.0", sandboxTier: "B", idleMs: 0, handshakeMs: 2_000, simTask: false, simStepMs: 0, diffNote: "unused", largeDiffBytes: 0 });
  await daemon.start();
  client = await PipeClient.connect(pipePath, readSessionToken(path.join(profileDir, "session.token")));
}, 60_000);

afterAll(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await client?.close();
  await daemon?.shutdown("test");
  closeOpenProjectStateDbs();
  for (const dir of cleanup.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
});

describe("EF without internet", () => {
  it("starts, makes a project and lists the connections", async () => {
    const folder = tempProfile("ef-nonet-ws-");
    cleanup.push(folder);
    await client.request("project.create", { workspaceDir: folder, title: "Offline" });
    await expect(client.request("connections.list", {})).resolves.toBeTruthy();
    await expect(client.request("connections.catalog", {})).resolves.toBeTruthy();
  }, 30_000);

  it("says that a message could not reach the AI, and what to do", async () => {
    const sent = (await client.request("chat.send", { text: "Build a task tracker" })) as { reply: string };
    expect(sent.reply).toContain("EF could not reach your AI connection. Check your internet.");
  }, 30_000);

  it("says that a sign-in could not reach GitHub", async () => {
    const flow = await client.request("connections.oauthStart", { provider: "copilot" });
    expect(JSON.stringify(flow)).toContain("EF could not reach GitHub. Check your internet connection");
    expect(refused.some((url) => url.startsWith("https://github.com/"))).toBe(true);
  }, 30_000);

  it("turns a bare network error of any other action into a sentence", () => {
    expect(plainError("fetch failed")).toContain("Check your internet connection");
    expect(plainError("getaddrinfo ENOTFOUND api.github.com")).toContain("Check your internet connection");
    expect(plainError("The task fetch failed twice")).toBe("The task fetch failed twice");
  });
});
