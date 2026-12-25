// covers: AREA-PLUGIN — EF discovery in stock OpenCode v2.4.5 with the real model (release: needs OPENCODE_V245_EXE and EF_LIVE_MODEL=1)
/* eslint-disable @typescript-eslint/no-explicit-any -- these tests read JSON from a foreign (OpenCode) HTTP server, whose shape is asserted field by field */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NamedPipeClient } from "@ef-harness/ipc";
import { sleep, startLive, until, type Live } from "./support/live.js";

/**
 * Real discovery against the real harnessd with a real DeepSeek model, so it only runs when asked for:
 *   EF_LIVE_MODEL=1 OPENCODE_V245_EXE=/path/to/opencode vitest run test/discovery.live.test.ts
 * The key is a placeholder (the sandbox network adds the real Authorization header for api.deepseek.com).
 * A 401 from the provider makes the model-backed assertions fail with the daemon's own message: mark the
 * step pending instead of retrying.
 */

const LIVE_MODEL = process.env.EF_LIVE_MODEL === "1";
const SUITE = "EF discovery in stock OpenCode v2.4.5 with the real model (no EF UI, native forms only)";

describe.skipIf(!LIVE_MODEL)(LIVE_MODEL ? SUITE : `${SUITE} [skipped: needs EF_LIVE_MODEL=1 and a real model]`, () => {
  let live: Live;
  let sessionID: string;
  beforeAll(async () => {
    live = await startLive({ linuxVaultDouble: true });
    await live.api("GET", "/api/location");
    await until("daemon launched", () => live.pluginEvents().some((e) => e.kind === "setup.daemon"), 40_000);
    const client = new NamedPipeClient({ pipePath: live.pipePath, tokenPath: live.tokenPath, clientName: "test-setup", requestTimeoutMs: 30_000 });
    await client.start();
    await client.request("connections.saveKey", { projectId: "m1", label: "deepseek test", rawKey: ["sk-", "test", "-loopback-0001"].join(""), provider: "deepseek" });
    await client.close();
    sessionID = (await live.api("POST", "/api/session", { title: "idea" })).json.data.id;
  }, 120_000);
  afterAll(async () => live?.stop());

  const openForm = async (): Promise<any> =>
    until("question form", async () => ((await live.api("GET", `/api/session/${sessionID}/form`)).json?.data ?? [])[0], 240_000, 1000);

  it("turns the idea into a native question form, then settles the answers in harnessd", async () => {
    await live.api("POST", `/api/session/${sessionID}/prompt`, {
      text: "A lunch-order app for our office: colleagues pick a meal before 11am and the office manager sees one order list. Web app, simple.",
    });
    const form = await openForm();
    expect(form.metadata?.kind).toBe("question");
    expect(form.fields.length).toBeGreaterThan(0);
    for (const field of form.fields) {
      expect(field.options.length).toBeGreaterThanOrEqual(2);
      expect(field.options[0].label).toMatch(/\(Recommended\)|Use your recommendation/);
    }

    const answer: Record<string, string> = {};
    for (const field of form.fields) answer[field.key] = field.options[0].label;
    expect((await live.api("POST", `/api/session/${sessionID}/form/${form.id}/reply`, { answer })).status).toBe(204);

    // The next card (or the plan) only exists because harnessd registered the answers: it is peer data.
    const next = await openForm();
    expect(next.id).not.toBe(form.id);
    expect(live.pluginEvents().filter((e) => e.kind === "turn.answer").length).toBeGreaterThan(0);
  }, 400_000);

  it("posts pipeline progress as session items without any OpenCode model request", async () => {
    // Answer further cards until harnessd moves on to the pipeline and a milestone is posted.
    const deadline = Date.now() + 300_000;
    while (Date.now() < deadline && !live.pluginEvents().some((e) => e.kind === "progress.posted")) {
      const forms = (await live.api("GET", `/api/session/${sessionID}/form`)).json?.data ?? [];
      const card = forms.find((f: any) => f.metadata?.kind === "question");
      if (card) {
        const answer: Record<string, string> = {};
        for (const field of card.fields) answer[field.key] = (field.options.find((o: any) => o.label === "Use your recommendation") ?? field.options[0]).label;
        await live.api("POST", `/api/session/${sessionID}/form/${card.id}/reply`, { answer });
      }
      await sleep(1500);
    }
    const posted = live.pluginEvents().find((e) => e.kind === "progress.posted");
    expect(posted?.text).toMatch(/complete|started|ready/i);
    const messages = (await live.api("GET", `/api/session/${sessionID}/message`)).json?.data ?? [];
    for (const message of messages.filter((m: any) => m.type === "assistant")) {
      // The EF Brain is a virtual model: nothing was billed or tokenised by OpenCode.
      expect(message.cost).toBe(0);
      expect(message.tokens.input).toBe(0);
    }
  }, 400_000);
});
