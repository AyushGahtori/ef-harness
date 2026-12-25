// covers: AREA-PLUGIN — in a real OpenCode server: a new chat in a folder with a project is asked, and moves to its own project (release: needs OPENCODE_V245_EXE)
/* eslint-disable @typescript-eslint/no-explicit-any -- these tests read JSON from a foreign (OpenCode) HTTP server, whose shape is asserted field by field */
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startLive, until, type Live } from "./support/live.js";

const IDEA = "Build a tiny notes tool";

/** The app draws only forms of these kinds; anything else is stored and never shown. */
const DRAWN = new Set(["question", "websearch.provider", "mcp-elicitation"]);

describe("a second idea in the same folder, in a real OpenCode", () => {
  let live: Live;
  beforeAll(async () => {
    live = await startLive();
    await live.api("GET", "/api/location");
    await until("plugin setup", () => live.pluginEvents().some((e) => e.kind === "setup.daemon"), 60_000);
  }, 180_000);
  afterAll(async () => live?.stop());

  const newChat = async (): Promise<string> => (await live.api("POST", "/api/session", { title: "t" })).json.data.id as string;
  const messages = async (sessionID: string): Promise<string> => JSON.stringify((await live.api("GET", `/api/session/${sessionID}/message`)).json?.data ?? []);

  it("asks, moves the chat into a new folder, and sends the message there", async () => {
    const first = await newChat();
    await live.api("POST", `/api/session/${first}/prompt`, { text: "A lunch-order app for our office" });
    // No provider key, so the reply says so; the message itself is now the project's history.
    await until("the first chat's reply", async () => /provider key/i.test(await messages(first)), 120_000, 1000);

    // A folder with no files of its own is never asked about: the project's first file is what makes this a question.
    fs.writeFileSync(path.join(live.projectDir, "notes.txt"), "notes of the first project\n");
    const second = await newChat();
    await live.api("POST", `/api/session/${second}/prompt`, { text: IDEA });
    const form = await until(
      "the project question",
      async () => ((await live.api("GET", `/api/session/${second}/form`)).json?.data ?? [])[0],
      90_000,
      1000,
    );
    expect(DRAWN.has(form.metadata?.kind)).toBe(true);
    expect(JSON.stringify(form)).toContain("already has the project");

    const replied = await live.api("POST", `/api/session/${second}/form/${form.id}/reply`, { answer: { decision: "Create a new folder" } });
    expect(replied.status).toBe(204);

    const wanted = path.join(live.projectDir, "build-a-tiny-notes-tool").toLowerCase();
    await until(
      "the chat to move",
      async () => String((await live.api("GET", `/api/session/${second}`)).json?.data?.location?.directory ?? "").toLowerCase() === wanted,
      120_000,
      1000,
    );
    // The new folder's plugin instance answered the re-sent message (again: no key), and did not ask again.
    await until("the reply in the new folder", async () => /provider key/i.test(await messages(second)), 120_000, 1000);
    expect(((await live.api("GET", `/api/session/${second}/form`)).json?.data ?? []).length).toBe(0);
    expect(live.pluginEvents().some((e) => e.kind === "project.placed")).toBe(true);
  }, 420_000);

  it("stays in the folder and sends the message when the typed answer is here", async () => {
    const third = await newChat();
    await live.api("POST", `/api/session/${third}/prompt`, { text: "Add a wishlist to it" });
    const form = await until("the project question", async () => ((await live.api("GET", `/api/session/${third}/form`)).json?.data ?? [])[0], 90_000, 1000);
    expect((await live.api("POST", `/api/session/${third}/form/${form.id}/reply`, { answer: { decision: "here" } })).status).toBe(204);
    // "here" continues the project. Without a way to reach a cloud model the plugin says so and keeps the request.
    await until("the held message's reply", async () => /provider key|I still have your request/i.test(await messages(third)), 120_000, 1000);
    const location = String((await live.api("GET", `/api/session/${third}`)).json?.data?.location?.directory ?? "");
    expect(location.toLowerCase()).toBe(live.projectDir.toLowerCase());
  }, 420_000);

  it("reads the code of a named folder after Git is set up there", async () => {
    const code = path.join(live.projectDir, "shop");
    fs.mkdirSync(code, { recursive: true });
    fs.writeFileSync(path.join(code, "package.json"), JSON.stringify({ name: "shop", version: "1.0.0" }));
    fs.writeFileSync(path.join(code, "cart.js"), "module.exports = [];\n");
    const fourth = await newChat();
    await live.api("POST", `/api/session/${fourth}/prompt`, { text: "Add a wishlist" });
    const answer = async (decision: string, contains: string): Promise<void> => {
      const form = await until(
        `the card about ${contains}`,
        async () => ((await live.api("GET", `/api/session/${fourth}/form`)).json?.data ?? []).find((item: any) => JSON.stringify(item).includes(contains)),
        90_000,
        1000,
      );
      expect((await live.api("POST", `/api/session/${fourth}/form/${form.id}/reply`, { answer: { decision } })).status).toBe(204);
    };
    await answer("Choose where it goes", "Where should this project go?");
    await answer("shop", "Type where it should go");
    await answer("Set up Git here", "no Git history");
    await until("the chat to move", async () => String((await live.api("GET", `/api/session/${fourth}`)).json?.data?.location?.directory ?? "").toLowerCase() === code.toLowerCase(), 120_000, 1000);
    await until("what was read", async () => /I read the code there/.test(await messages(fourth)), 60_000, 1000);
    expect(fs.existsSync(path.join(code, ".git"))).toBe(true);
  }, 420_000);
});
