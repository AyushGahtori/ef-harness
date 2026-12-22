// covers: AREA-PLUGIN — a new chat in a folder with a project is asked, against a real daemon, and gets its own project
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { inProcessDaemon, tempDir, type TestDaemon } from "@ef-harness/test-kit";
import { createModelGateway, type ModelGateway } from "../../daemon/src/models/model-gateway.js";
import type { FormReply } from "../src/server/action-forms.js";
import type { EfPluginConfig } from "../src/server/config.js";
import { HarnessdClient } from "../src/server/harnessd/client.js";
import { ProjectMap } from "../src/server/project-map.js";
import { CREATE_FOLDER, ProjectPlaceFlow, SET_UP_GIT } from "../src/server/project-place-flow.js";

const quiet = (): void => undefined;

let daemon: TestDaemon;
let folder: string;
const clients: HarnessdClient[] = [];

/** A model that answers at once: a sent message must leave history, whatever it says. */
const gateway = createModelGateway({
  providerOverride: { provider: "openai", apiKey: ["sk-", "test", "-separate"].join("") },
  overrideAdapters: {
    // Sorts each message as a request to build.
    planner: { complete: async () => ({ text: '{"kind":"build"}' }) },
    discoveryPrimary: { complete: async () => ({ text: "{}" }) },
    discoveryStrongerReviewer: { complete: async () => ({ text: "{}" }) },
  },
});

beforeEach(async () => {
  daemon = await inProcessDaemon({ modelGateway: gateway, probeOnStartup: false });
  folder = tempDir("folder-desk");
  fs.mkdirSync(path.join(folder, ".git"), { recursive: true });
});
afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => undefined);
  await daemon?.close();
});

async function instance(directory: string) {
  const config: EfPluginConfig = {
    pipePath: daemon.pipePath,
    profileDir: daemon.profileDir,
    tokenPath: path.join(daemon.profileDir, "session.token"),
    autoLaunch: false,
    nodePath: process.execPath,
    daemonEntry: undefined,
    daemonVersion: undefined,
    launchTimeoutMs: 30_000,
    turnTimeoutMs: 60_000,
    logFile: undefined,
  };
  const client = new HarnessdClient(config, quiet);
  clients.push(client);
  await client.connect();
  const projects = new ProjectMap(client, directory, quiet);
  projects.setOpenCodeProjectId("oc-project");
  client.projectScope = () => projects.projectId;
  const stored = new Map<string, unknown>();
  const moves: string[] = [];
  let reply: ((value: FormReply) => Promise<void>) | undefined;
  const flow = new ProjectPlaceFlow({
    client,
    directory,
    projects,
    forms: {
      open: async (_input: unknown, handle: (value: FormReply) => Promise<void>) => {
        reply = handle;
        return "form-1";
      },
    } as never,
    storage: { get: async (key: string) => stored.get(key), set: async (key: string, value: unknown) => void stored.set(key, value) } as never,
    move: async (_sessionID, target) => void moves.push(target),
    prompt: async () => undefined,
    apply: async () => ({ text: "" }),
    post: async () => undefined,
    log: quiet,
  });
  return { client, projects, flow, moves, answer: async (decision: string) => reply?.({ decision } as FormReply) };
}

describe("where a second idea goes, against a real daemon", () => {
  it("is asked about, gets its own project, and that project's chat is not asked", async () => {
    const desk = await instance(folder);
    await desk.projects.ensureOpen("ses-first");
    // The reply does not matter here; the message itself is the project's history.
    await desk.client.call("chat.send", { text: "Build a shop with a cart", op_id: "op-first", threadId: "ses-first" }).catch(() => undefined);
    // While the first project is only talk (no files yet), a new chat joins this folder unasked. Give it work on disk.
    fs.writeFileSync(path.join(folder, "index.html"), "<!doctype html><title>Shop</title>\n");

    const held = await desk.flow.gate("ses-second", "Build a tiny notes tool");
    expect(held?.text).toContain("already has the project");
    await desk.answer(CREATE_FOLDER);
    expect(desk.moves).toEqual([path.join(folder, "build-a-tiny-notes-tool")]);

    const moved = await instance(desk.moves[0] as string);
    expect(await moved.flow.gate("ses-second", "Build a tiny notes tool")).toBeNull();
    expect((await moved.projects.ensureKnown()).projectId).not.toBe((await desk.projects.ensureKnown()).projectId);
    // The chat that started the first project is never asked.
    expect(await desk.flow.gate("ses-first", "add a wishlist")).toBeNull();
  });

  it("a send that fails on a lost database does not tie the chat to that project", async () => {
    const first = await instance(folder);
    const { projectId } = await first.projects.ensureOpen("ses-before");
    const profileDir = daemon.profileDir;
    for (const client of clients.splice(0)) await client.close().catch(() => undefined);
    await daemon.close();
    fs.rmSync(path.join(profileDir, "projects", projectId), { recursive: true, force: true });
    daemon = await inProcessDaemon({ profileDir, modelGateway: gateway, probeOnStartup: false });

    // What a chat message does: open the folder's project for this chat, then send.
    const desk = await instance(folder);
    await desk.projects.ensureOpen("ses-lost");
    await expect(desk.client.call("chat.send", { text: "Build a notes tool", op_id: "op-lost", threadId: "ses-lost" })).rejects.toThrow(/needs repair/);

    const links = (await desk.client.call("links.get", { opencodeSessionId: "ses-lost" })) as { links: unknown[] };
    expect(links.links).toEqual([]);
    // So the same chat is still asked, and offered a new project.
    expect((await desk.flow.gate("ses-lost", "Build a notes tool"))?.text).toContain("lost its data");
  });

  it("does not create a project by itself when the window only reads a folder with files", async () => {
    fs.writeFileSync(path.join(folder, "todo.txt"), "x");
    const desk = await instance(folder);
    await expect(desk.projects.ensureKnown()).rejects.toThrow(/no EF project in this folder yet/);
    const summary = (await desk.client.call("projects.summary", {})) as { projects: unknown[] };
    expect(summary.projects).toEqual([]);
    expect(fs.readdirSync(folder).filter((name) => name !== ".git")).toEqual(["todo.txt"]);
  });

  it("a named folder with code and no Git gets Git on request, then the project, in that very folder", async () => {
    fs.writeFileSync(path.join(folder, "todo.txt"), "x");
    const code = path.join(folder, "shop");
    fs.mkdirSync(code);
    fs.writeFileSync(path.join(code, "cart.js"), "module.exports = [];\n");
    const desk = await instance(folder);
    expect((await desk.flow.gate("ses-code", "Add a wishlist"))?.text).toContain("already has files");
    await desk.answer("shop");
    expect(fs.existsSync(path.join(code, ".git"))).toBe(false);
    await desk.answer(SET_UP_GIT);
    expect(desk.moves).toEqual([code]);
    const inside = await instance(code);
    expect((await inside.projects.ensureKnown()).workspaceDir.toLowerCase()).toBe(code.toLowerCase());
    expect(await inside.flow.gate("ses-code", "Add a wishlist")).toBeNull();
  });
});
