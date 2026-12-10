// covers: AREA-PLUGIN — EF plugin in stock OpenCode v2.4.5 (release: needs OPENCODE_V245_EXE): setup, daemon launch, default agent, a chat turn
/* eslint-disable @typescript-eslint/no-explicit-any -- these tests read JSON from a foreign (OpenCode) HTTP server, whose shape is asserted field by field */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startLive, until, type Live } from "./support/live.js";

async function waitIdle(live: Live, sessionID: string): Promise<any[]> {
  return until("session idle", async () => {
    const messages = (await live.api("GET", `/api/session/${sessionID}/message`)).json?.data ?? [];
    return messages[0]?.type === "idle" ? messages : undefined;
  }, 120_000);
}

describe("EF plugin in stock OpenCode v2.4.5, no provider key", () => {
  let live: Live;
  beforeAll(async () => {
    live = await startLive();
    await live.api("GET", "/api/location");
    await until("plugin setup", () => live.pluginEvents().some((e) => e.kind === "setup.done"), 40_000);
  }, 120_000);
  afterAll(async () => live?.stop());

  it("loads, starts the real harnessd, and makes EF Company the default agent", async () => {
    await until("harnessd launched", () => live.pluginEvents().some((e) => e.kind === "setup.daemon"), 40_000);
    const launched = live.pluginEvents().find((e) => e.kind === "setup.daemon");
    expect(launched?.outcome).toBe("started");
    expect(live.daemonPid()).toBeGreaterThan(0);
    const agents = (await live.api("GET", "/api/agent")).json?.data ?? [];
    const ef = agents.find((a: any) => a.id === "ef-company");
    expect(ef?.model).toEqual({ providerID: "ef-harness", id: "brain" });
  });

  it("a user message reaches harnessd chat.send and the reply is harnessd's own", async () => {
    const created = await live.api("POST", "/api/session", { title: "t" });
    const sessionID = created.json.data.id as string;
    const sent = await live.api("POST", `/api/session/${sessionID}/prompt`, { text: "A lunch-order app for our office" });
    expect(sent.status).toBe(200);
    const messages = await waitIdle(live, sessionID);
    const assistant = messages.find((m) => m.type === "assistant");
    expect(assistant?.agent).toBe("ef-company");
    const text = JSON.stringify(assistant?.content);
    expect(text).toMatch(/provider key/i);
    // peer data: the turn is a row in harnessd's own database, not a local flag
    await until("the user turn is stored by harnessd", () => {
      const rows = live.stateDb().prepare("SELECT role, text FROM chat_turns ORDER BY created_at").all() as { role: string; text: string }[];
      return rows.some((row) => row.role === "user" && row.text.includes("lunch-order"));
    }, 10_000);
  });
});
