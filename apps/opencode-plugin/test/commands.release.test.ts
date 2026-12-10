// covers: AREA-PLUGIN — EF slash commands in stock OpenCode v2.4.5 (release: needs OPENCODE_V245_EXE) against the real daemon
/* eslint-disable @typescript-eslint/no-explicit-any -- these tests read JSON from a foreign (OpenCode) HTTP server, whose shape is asserted field by field */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sleep, startLive, until, type Live } from "./support/live.js";

async function runCommand(live: Live, sessionID: string, name: string, text = ""): Promise<string> {
  const seen = new Set<string>(((await live.api("GET", `/api/session/${sessionID}/message`)).json?.data ?? []).map((m: any) => m.id));
  const sent = await live.api("POST", `/api/session/${sessionID}/command`, { name, text });
  expect(sent.status).toBe(204);
  // The reply is a new assistant message; the session may stay open afterwards (a pending question card is
  // the correct next state), so wait for the message and not for idle.
  const assistant = await until(`reply to /${name}`, async () => {
    const all = (await live.api("GET", `/api/session/${sessionID}/message`)).json?.data ?? [];
    return all.find((m: any) => m.type === "assistant" && !seen.has(m.id) && (m.content ?? []).some((part: any) => part.type === "text"));
  }, 60_000);
  return (assistant.content ?? []).filter((part: any) => part.type === "text").map((part: any) => part.text).join("\n");
}

describe("EF slash commands in stock OpenCode v2.4.5 against the real harnessd", () => {
  let live: Live;
  let sessionID: string;
  beforeAll(async () => {
    live = await startLive();
    await live.api("GET", "/api/location");
    await until("daemon launched", () => live.pluginEvents().some((e) => e.kind === "setup.daemon"), 40_000);
    sessionID = (await live.api("POST", "/api/session", { title: "commands" })).json.data.id;
  }, 120_000);
  afterAll(async () => live?.stop());

  it("lists the EF commands next to OpenCode's own", async () => {
    const names = ((await live.api("GET", "/api/command")).json?.data ?? []).map((c: any) => c.name);
    for (const name of ["accept", "autopilot", "defer", "plan", "build", "pause", "stop", "resume", "status"]) expect(names).toContain(name);
  });

  it("/status is answered by harnessd's own state, with no model involved", async () => {
    const text = await runCommand(live, sessionID, "status");
    expect(text).toMatch(/discovery/i);
    expect(text).toMatch(/must-ask|settled/i);
    await until("project mapped", () => live.pluginEvents().some((e) => e.kind === "project.created"), 20_000);
  });

  it("/accept settles the recommended answers in harnessd and says so in plain language", async () => {
    const text = await runCommand(live, sessionID, "accept");
    expect(text).toMatch(/settled|chosen/i);
    expect(text).not.toMatch(/error|exception|undefined/i);
    await sleep(100);
  });

  it("/plan before a plan exists says so in plain language", async () => {
    // A fresh session: /accept above left a question card open in the first one, and OpenCode (correctly)
    // holds later turns of a session until its open question is answered.
    const fresh = (await live.api("POST", "/api/session", { title: "plan" })).json.data.id as string;
    const text = await runCommand(live, fresh, "plan");
    expect(text).toMatch(/plan/i);
    expect(text).not.toMatch(/undefined|\[object/i);
  });

  it("recovers when harnessd goes away: the next command relaunches it and reconnects", async () => {
    const pid = live.daemonPid();
    expect(pid).toBeGreaterThan(0);
    process.kill(pid as number, "SIGKILL");
    await until("daemon gone", () => {
      try {
        process.kill(pid as number, 0);
        return undefined;
      } catch {
        return true;
      }
    }, 10_000);
    const fresh = (await live.api("POST", "/api/session", { title: "after-restart" })).json.data.id as string;
    const text = await runCommand(live, fresh, "status");
    expect(text).toMatch(/discovery/i);
    expect(live.daemonPid()).not.toBe(pid);
  }, 90_000);
});
