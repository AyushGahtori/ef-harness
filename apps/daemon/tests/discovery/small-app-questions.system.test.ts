// covers: AREA-DISCOVERY — a small app is asked a handful of questions, not the whole catalog, and nothing is shown as an id
import fs from "node:fs";
import path from "node:path";
import { closeOpenProjectStateDbs } from "@ef-harness/db";
import { uniquePipe } from "@ef-harness/test-kit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { writtenInAnotherLanguage } from "../../src/discovery/discovery-catalog.js";
import { createHarnessDaemon, type HarnessDaemon } from "../../src/bootstrap/daemon-server.js";
import { readSessionToken } from "../../src/bootstrap/session-token.js";
import { ModelGateway } from "../../src/models/model-gateway.js";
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

interface Question {
  readonly questionId: string;
  readonly criterionId: string;
  readonly optionsVersion: number;
  readonly options: readonly { readonly id: string; readonly recommended: boolean }[];
}
interface Discovery {
  readonly currentCard: { readonly questions: readonly Question[] } | null;
  readonly readiness: { readonly canStart: { readonly ready: boolean } };
  readonly chosenForYou: readonly { readonly criterionId: string; readonly value: string }[];
}

/** Sends the description, takes the recommended answer to each question, and returns what was asked. */
async function interview(
  text: string,
  thenSays: readonly string[] = [],
  /** Typed under the first card that is not about what the app is, in place of picking a choice. */
  typed: string | null = null,
): Promise<{ readonly asked: string[]; readonly replies: string[]; readonly end: Discovery }> {
  // A model that answers nothing usable: what is asked then comes from EF's own rules alone.
  vi.spyOn(ModelGateway.prototype as unknown as { resolveCredentials: () => Promise<void> }, "resolveCredentials").mockResolvedValue();
  vi.spyOn(ModelGateway.prototype, "routingSummary").mockReturnValue({ configured: true, roles: {}, routes: {}, spentMicroUsd: 0, capMicroUsd: 1e7 } as never);
  vi.spyOn(ModelGateway.prototype, "completeRoleTurn").mockResolvedValue({ text: "{}", parsed: {}, finishReason: "stop" } as never);
  const profileDir = tempProfile("ef-small-prof-");
  const folder = tempProfile("ef-small-ws-");
  cleanup.push(profileDir, folder);
  const pipePath = uniquePipe("ef-small");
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
    autoTriggerPipeline: false,
  });
  await daemon.start();
  const client = await PipeClient.connect(pipePath, readSessionToken(path.join(profileDir, "session.token")));
  running = { daemon, client };
  await client.request("project.create", { workspaceDir: folder, title: "Small" });

  const sent = (await client.request("chat.send", { text })) as { reply: string; discovery: Discovery };
  const replies = [sent.reply];
  const asked: string[] = [];
  let end = sent.discovery;
  for (const more of thenSays) {
    const next = (await client.request("chat.send", { text: more })) as { reply: string; discovery: Discovery };
    replies.push(next.reply);
    end = next.discovery;
  }
  while (!end.readiness.canStart.ready && asked.length < 30) {
    const question = end.currentCard!.questions[0]!;
    asked.push(question.criterionId);
    const option = question.options.find((item) => item.recommended) ?? question.options[0]!;
    const words = typed !== null && !/^(?:product|workflows)\./.test(question.criterionId) ? typed : null;
    if (words !== null) typed = null;
    const result = (await client.request("discovery.answer", {
      questionId: question.questionId,
      optionsVersion: question.optionsVersion,
      selectedOptionIds: words === null ? [option.id] : [],
      ...(words === null ? {} : { freeText: words }),
    })) as { discovery: Discovery; messages: readonly { readonly text: string }[] };
    replies.push(result.messages.at(-1)!.text);
    end = result.discovery;
  }
  return { asked, replies, end };
}

describe("the questions for a small app", () => {
  it("are not restarted by a greeting: no model is asked and the open question stays", async () => {
    await interview("Build me a to-do list app");
    const asked = vi.mocked(ModelGateway.prototype.completeRoleTurn).mock.calls.length;

    const hi = (await running!.client.request("chat.send", { text: "thanks" })) as { reply: string };

    expect(hi.reply).toContain("Tell me what you want to build");
    expect(vi.mocked(ModelGateway.prototype.completeRoleTurn).mock.calls).toHaveLength(asked);
  });

  it("include two of the model's own at most for a short description, however many it offers", async () => {
    const offered = ["overdue_items", "shared_edit", "list_limit", "repeat_rule", "done_order", "empty_title"].map((name) => ({
      criterion_id: `project.${name}`,
      question_id: `Q-PROJ-${name}`,
      title: `Task ${name}`,
      question: `How should a task list handle ${name.replace("_", " ")}?`,
      why_it_matters: "It changes what a saved task does.",
      risk_tier: "medium",
      options: [
        { id: "keep", label: "Keep it as it is", consequence: "Nothing moves.", recommended: true },
        { id: "move", label: "Move it to the top", consequence: "The order changes.", recommended: false },
      ],
    }));
    vi.spyOn(ModelGateway.prototype, "adapterForRole").mockReturnValue({
      completeTurn: async () => ({ text: "", parsed: { questions: offered }, finishReason: "stop" }),
      completeJson: async () => ({ text: "{}", parsed: {} }),
    } as never);

    const { asked } = await interview(
      "Build me a to-do list app where I can add tasks, tick them off and see what is still left to do each day.",
    );

    expect(asked.filter((id) => id.startsWith("project."))).toHaveLength(2);
    expect(asked.length).toBeLessThanOrEqual(6);
  });

  it("are a handful for a to-do list, with the rest chosen and listed in words", async () => {
    const { asked, replies, end } = await interview("Build me a to-do list app");

    expect(end.readiness.canStart.ready).toBe(true);
    expect(asked.length).toBeLessThanOrEqual(5);
    for (const needless of ["tenancy.model", "time.jobs_and_zones", "data.money_storage", "privacy.class", "integrations.external"]) {
      expect(asked).not.toContain(needless);
    }
    // One platform question at most, not the same one under two names.
    expect(asked.filter((id) => id.startsWith("delivery.platform"))).toHaveLength(0);
    expect(end.chosenForYou.find((entry) => entry.criterionId === "time.jobs_and_zones")?.value).toContain("No clock rules");
    expect(end.chosenForYou.find((entry) => entry.criterionId === "data.money_storage")?.value).not.toContain("_");
    expect(replies.join(" ")).not.toMatch(/product\.purpose|product\.audience|workflows\.primary|must-ask/);
  });

  it("leave nothing out for a description in another language, whose words EF cannot read", () => {
    for (const text of ["todo app", "a recipe tracker", "Build me a to-do list app"]) expect(writtenInAnotherLanguage(text), text).toBe(false);
    for (const text of ["Quiero una tienda para mi negocio", "Voglio un sito per il mio bar", "मेरी दुकान के लिए एक ऐप", "帮我做一个记账软件"]) expect(writtenInAnotherLanguage(text), text).toBe(true);
  });

  it("do not keep 'nothing about people' once a later message says names and phones are stored", async () => {
    const { end } = await interview("Build me a to-do list app", ["Each task also keeps the name and phone number of the customer it is for, so I can call them."]);

    const privacy = end.chosenForYou.find((entry) => entry.criterionId === "privacy.class");
    expect(privacy?.value).toContain("Names");
  });

  it("still ask what the description raises", async () => {
    const { asked, end } = await interview("Build me an app where customers book appointments at my shop and pay online");

    const chosen = end.chosenForYou.map((entry) => entry.criterionId);
    expect(chosen).not.toContain("time.jobs_and_zones");
    expect(chosen).not.toContain("constraints.deadline_budget");
    expect(asked).toContain("product.purpose");
  });

  it("end for good at 'we don't send emails or texts', and at 'sensible defaults for the rest'", async () => {
    vi.spyOn(ModelGateway.prototype, "adapterForRole").mockReturnValue({
      completeTurn: async () => ({ text: "", parsed: { questions: [] }, finishReason: "stop" }),
      completeJson: async () => ({ text: "{}", parsed: {} }),
    } as never);
    const BAKERY =
      "I run a small bakery and I want customers to order custom cakes - size, flavour, message on top, pickup date - and a list where I can see and mark orders ready.";
    const { asked, end } = await interview(BAKERY, [
      "We don't send emails or texts, the message is just icing written on the cake!",
      "Just pick sensible simple defaults for the rest, I just want the cake order form and my order list.",
    ]);

    expect(asked.filter((id) => /^(?:messaging|privacy)\./.test(id))).toEqual([]);
    expect(end.readiness.canStart.ready).toBe(true);
    expect(end.currentCard).toBeNull();
    const chosen = new Map(end.chosenForYou.map((entry) => [entry.criterionId, entry.value]));
    expect([...chosen.keys()].filter((id) => /^(?:messaging\.|privacy\.(?!class))/.test(id))).toEqual([]);
    expect(chosen.get("privacy.class") ?? "Names").toContain("Names");
    expect(chosen.size).toBeGreaterThan(5);
  });

  it("take the same words typed under a question card", async () => {
    vi.spyOn(ModelGateway.prototype, "adapterForRole").mockReturnValue({
      completeTurn: async () => ({ text: "", parsed: { questions: [] }, finishReason: "stop" }),
      completeJson: async () => ({ text: "{}", parsed: {} }),
    } as never);

    const { asked, end } = await interview(
      "I run a small bakery. Customers order cakes and get an email when the cake is ready.",
      [],
      "We don't send emails or texts after all. Just pick sensible simple defaults for the rest.",
    );

    const after = asked.slice(asked.findIndex((id) => !/^(?:product|workflows)\./.test(id)) + 1);
    expect(after.filter((id) => !/^(?:product|workflows)\./.test(id))).toEqual([]);
    expect(end.readiness.canStart.ready).toBe(true);
    expect(end.chosenForYou.filter((entry) => entry.criterionId.startsWith("messaging.") && entry.value !== "not_applicable")).toEqual([]);
  });
});
