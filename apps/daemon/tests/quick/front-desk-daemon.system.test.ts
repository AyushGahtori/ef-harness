// covers: B14, M1, M5, M6 through chat.send — no model, no network: the classification is stubbed
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { closeOpenProjectStateDbs } from "@ef-harness/db";
import { uniquePipe } from "@ef-harness/test-kit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { affectedByChange } from "../../src/chat/plan-revision.js";
import { createHarnessDaemon, type HarnessDaemon } from "../../src/bootstrap/daemon-server.js";
import { readSessionToken } from "../../src/bootstrap/session-token.js";
import { SteeringHandler } from "../../src/steering/steering-handler.js";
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

async function openOwnFolder(): Promise<PipeClient> {
  const profileDir = tempProfile("ef-desk-prof-");
  const folder = tempProfile("ef-desk-ws-");
  cleanup.push(profileDir, folder);
  fs.writeFileSync(path.join(folder, "button.js"), 'export const label = "Save";\n');
  fs.writeFileSync(path.join(folder, "README.md"), "# My app\n");
  for (const args of [["init", "-b", "main"], ["add", "-A"], ["-c", "user.name=Me", "-c", "user.email=me@example.invalid", "commit", "-m", "mine"]]) {
    spawnSync("git", ["-C", folder, ...args], { windowsHide: true });
  }
  const pipePath = uniquePipe("ef-desk");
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
  await client.request("project.create", { workspaceDir: folder, title: "Mine", inPlace: true });
  return client;
}

const send = async (client: PipeClient, text: string) =>
  (await client.request("chat.send", { text })) as { reply: string; questionCard?: unknown };

describe("a message in your own folder of code", () => {
  it("takes the quick road for a small change: no interview card", async () => {
    vi.spyOn(SteeringHandler.prototype, "classify").mockResolvedValue({ kind: "change", targets: [], small: true });
    const client = await openOwnFolder();
    const result = await send(client, "change the button text");
    // No AI is connected here, so the quick road says so. The interview would have answered with a card or a key notice.
    expect(result.reply).toContain("Nothing was changed.");
    expect(result.questionCard ?? null).toBeNull();
  });

  it("answers the screen's card calls, and does nothing when nothing waits", async () => {
    const client = await openOwnFolder();
    expect(await client.request("quick.state", {})).toEqual({ waiting: null, kept: null });
    expect(await client.request("quick.answer", { answer: "yes" })).toEqual({ ok: false, reply: "Nothing is waiting for an answer." });
    expect(await client.request("quick.undo", {})).toMatchObject({ ok: false });
  });

  it("asks about your documents before a feature is planned, then goes on with your message", async () => {
    vi.spyOn(SteeringHandler.prototype, "classify").mockResolvedValue({ kind: "add", targets: [] });
    const client = await openOwnFolder();
    expect((await send(client, "add dark mode")).reply).toBe("I found README.md (1 page) in your folder. Use them? Say yes or no.");
    expect((await send(client, "yes")).reply).toContain("I could not plan this just now.");
  });
});

describe("a change to a finished plan (M5)", () => {
  it("says what it touches", () => {
    const rows = [
      { id: "t1", feature: "a" },
      { id: "t2", feature: "a" },
      { id: "t3", feature: "b" },
    ];
    const db = { writer: { all: () => rows } } as never;
    expect(affectedByChange(db, ["t2"])).toBe("This touches 1 of 2 features, 1 of 3 tasks. ");
    expect(affectedByChange(db, [])).toBe("");
  });
});
