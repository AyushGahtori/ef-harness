// covers: AREA-DISCOVERY — long text, a vague idea, plan only, changes while planning and other languages, end to end
import fs from "node:fs";
import path from "node:path";
import { closeOpenProjectStateDbs } from "@ef-harness/db";
import { uniquePipe } from "@ef-harness/test-kit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHarnessDaemon, type HarnessDaemon } from "../../src/bootstrap/daemon-server.js";
import { readSessionToken } from "../../src/bootstrap/session-token.js";
import { markPlanChangesUsed, planChangeStates, planningNote, revisePlan } from "../../src/chat/plan-revision.js";
import { ModelGateway } from "../../src/models/model-gateway.js";
import { ProjectRuntimeManager } from "../../src/project/project-runtime.js";
import { openHarnessDatabases } from "../../src/bootstrap/databases.js";
import { globalDatabasePath, stateDatabasePath } from "../../src/bootstrap/paths.js";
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

interface Turn {
  readonly feature: string;
  readonly system: string;
  readonly user: string;
}
interface Discovery {
  readonly currentCard: { readonly questions: readonly { readonly questionId: string; readonly criterionId: string; readonly text: string; readonly optionsVersion: number; readonly options: readonly { readonly id: string; readonly label: string; readonly recommended: boolean }[] }[] } | null;
  readonly readiness: { readonly canStart: { readonly ready: boolean } };
  readonly takenFromText?: readonly { readonly criterionId: string; readonly value: string; readonly from: string }[];
  readonly planOnly?: boolean;
}

/** A stand-in model. `answers` says what it replies per step; the rest comes back empty. */
async function boot(answers: (turn: Turn) => Record<string, unknown> | Error = () => ({}), phase?: "plan_preview") {
  const turns: Turn[] = [];
  vi.spyOn(ModelGateway.prototype as unknown as { resolveCredentials: () => Promise<void> }, "resolveCredentials").mockResolvedValue();
  vi.spyOn(ModelGateway.prototype, "routingSummary").mockReturnValue({ configured: true, roles: {}, routes: {}, spentMicroUsd: 0, capMicroUsd: 1e7 } as never);
  vi.spyOn(ModelGateway.prototype, "completeRoleTurn").mockImplementation((async (_role: string, input: { feature?: string; systemPrompt?: string; stageGuide?: string; messages: { text: string }[] }) => {
    const turn = { feature: String(input.feature), system: `${input.systemPrompt ?? ""}\n${input.stageGuide ?? ""}\n${input.messages.map((m) => m.text).join("\n")}`, user: input.messages.at(-1)!.text };
    turns.push(turn);
    const parsed = answers(turn);
    if (parsed instanceof Error) throw parsed;
    return { text: JSON.stringify(parsed), parsed, finishReason: "stop" };
  }) as never);
  const profileDir = tempProfile("ef-promise-prof-");
  const folder = tempProfile("ef-promise-ws-");
  cleanup.push(profileDir, folder);
  if (phase) await seed(profileDir, folder, phase);
  const pipePath = uniquePipe("ef-promise");
  const daemon = createHarnessDaemon({ profileDir, pipePath, daemonVersion: "0.0.0", sandboxTier: "B", idleMs: 0, handshakeMs: 2_000, simTask: false, simStepMs: 0, diffNote: "unused", largeDiffBytes: 0, autoTriggerPipeline: false });
  await daemon.start();
  const client = await PipeClient.connect(pipePath, readSessionToken(path.join(profileDir, "session.token")));
  running = { daemon, client };
  await client.request(phase ? "project.open" : "project.create", { workspaceDir: folder, ...(phase ? {} : { title: "Promise" }) });
  const send = async (text: string) => (await client.request("chat.send", { text })) as { reply: string; discovery?: Discovery };
  /** Takes the recommended answer until EF can start, and returns what was asked. */
  const finish = async (first: Discovery): Promise<string[]> => {
    let end = first;
    const asked: string[] = [];
    while (end.currentCard && !end.readiness.canStart.ready && asked.length < 30) {
      const question = end.currentCard.questions[0]!;
      asked.push(question.criterionId);
      const option = question.options.find((item) => item.recommended) ?? question.options[0]!;
      end = ((await client.request("discovery.answer", { questionId: question.questionId, optionsVersion: question.optionsVersion, selectedOptionIds: [option.id] })) as { discovery: Discovery }).discovery;
    }
    return asked;
  };
  return { client, turns, send, finish };
}

/** A project already past the interview. */
async function seed(profile: string, workspace: string, phase: "plan_preview"): Promise<void> {
  const opened = openHarnessDatabases(globalDatabasePath(profile), stateDatabasePath(profile), "0.0.0");
  try {
    const projects = new ProjectRuntimeManager({ profileDir: profile, appVersion: "0.0.0", broker: opened.broker });
    await projects.createProject({ workspaceDir: workspace, title: "Promise" });
    projects.setPhase(phase);
    projects.close();
  } finally {
    opened.broker.close();
    opened.project.close();
    opened.telemetry.close();
  }
}

const LONG = [
  "Build me a booking app for my hair salon.",
  ...Array.from({ length: 250 }, (_, i) => `Detail ${String(i)}: the screen keeps a calm layout and clear words.`),
  "The people who use it are my clients and two stylists.",
].join("\n");

const readsAudience = (turn: Turn): Record<string, unknown> =>
  turn.feature === "discovery:read-text" && turn.user.includes("my clients and two stylists")
    ? { answers: [{ criterion: "product.audience", value: "my clients and two stylists", quote: "my clients and two stylists" }], contradictions: [] }
    : turn.feature === "discovery:read-text"
      ? { answers: [], contradictions: [] }
      : {};

describe("a long description", () => {
  it("is read to its end, what it says is shown and not asked, and it is not read twice", async () => {
    const app = await boot(readsAudience);

    const sent = await app.send(LONG);

    expect(sent.reply).toContain("Taken from your text");
    expect(sent.reply).toContain("my clients and two stylists");
    expect(sent.reply).toContain("characters of your text");
    expect(sent.discovery?.takenFromText).toMatchObject([{ criterionId: "product.audience", from: "your message" }]);
    const reads = app.turns.filter((turn) => turn.feature === "discovery:read-text").length;
    const later = await app.send("Keep it simple");
    expect(later.reply).not.toContain("characters of your text");
    expect(app.turns.filter((turn) => turn.feature === "discovery:read-text")).toHaveLength(reads);
    expect(await app.finish(later.discovery!)).not.toContain("product.audience");
    expect(app.turns.filter((turn) => turn.feature === "discovery:read-text")).toHaveLength(reads);

    // The person can change it like any other answer, and it then leaves the list.
    const changed = (await app.client.request("discovery.answer", { questionId: "product.audience", freeText: "only the two stylists" })) as { discovery: Discovery };
    expect(changed.discovery.takenFromText ?? []).toEqual([]);
  });

  it("says so when the rest could not be read, and asks as before", async () => {
    const app = await boot((turn) => (turn.feature === "discovery:read-text" ? new Error("model down") : {}));

    const sent = await app.send(LONG);

    expect(sent.reply).toContain("I could not read the rest of your text");
    expect(sent.discovery?.takenFromText).toBeUndefined();
  });
});

describe("an attached document", () => {
  it("answers what it says, so the interview does not ask it", async () => {
    const app = await boot(readsAudience);
    const readme = "# Salon booking\nThe people who use it are my clients and two stylists.\n";

    const sent = (await app.client.request("chat.send", {
      text: "Build what my notes describe",
      attachments: [{ fileName: "README.md", mimeType: "text/markdown", base64Data: Buffer.from(readme).toString("base64") }],
    })) as { reply: string; discovery: Discovery };

    expect(sent.discovery.takenFromText).toMatchObject([{ criterionId: "product.audience", from: "README.md" }]);
    expect(await app.finish(sent.discovery)).not.toContain("product.audience");
  });
});

describe("a vague idea", () => {
  const guesses = (turn: Turn): Record<string, unknown> =>
    turn.feature === "discovery:guess" ? { guess: "I think you want a page with your products and a contact form.", choices: ["Show my products", "Take orders", "Track stock"] } : {};

  it("gets one guess with choices before any other question, for one model call", async () => {
    const app = await boot(guesses);

    const sent = await app.send("an app for my shop");

    expect(sent.reply).toContain("I think you want a page with your products");
    expect(sent.discovery?.currentCard?.questions).toHaveLength(1);
    const card = sent.discovery!.currentCard!.questions[0]!;
    expect(card.options.map((o) => o.label)).toEqual(["Show my products", "Take orders", "Track stock"]);
    expect(app.turns.map((turn) => turn.feature)).toEqual(["discovery:guess"]);

    const answered = (await app.client.request("discovery.answer", { questionId: card.questionId, optionsVersion: card.optionsVersion, selectedOptionIds: [card.options[1]!.id] })) as { discovery: Discovery; messages: { role: string; text: string }[] };
    expect(answered.messages.filter((m) => m.role === "user").at(-1)?.text).toBe("Take orders");
    const asked = await app.finish(answered.discovery);
    expect(asked).not.toContain("product.purpose");
    expect(asked.length + 1).toBeLessThanOrEqual(5);
  });

  it("takes the person's own words, or yes, typed in the chat", async () => {
    const app = await boot(guesses);
    await app.send("an app for my shop");

    const sent = await app.send("yes");

    expect(sent.discovery?.currentCard?.questions[0]?.criterionId).not.toBe("product.purpose");
    expect(app.turns.filter((turn) => turn.feature === "discovery:guess")).toHaveLength(1);
    expect(app.turns.find((turn) => turn.feature === "discovery:opening-review@1")?.system).toContain("Show my products");
  });
});

describe("another language", () => {
  it("is asked no more than English is, and the model is told to write in it", async () => {
    const english = await boot();
    const asked = await english.finish((await english.send("Build me a to-do list app")).discovery!);
    await running!.client.close();
    await running!.daemon.shutdown("test");
    running = null;
    vi.restoreAllMocks();

    const spanish = await boot((turn) => (turn.feature === "discovery:translate" ? { english: "Build me a to-do list app" } : {}));
    const first = await spanish.send("Quiero una aplicación para mi lista de tareas");

    expect((await spanish.finish(first.discovery!)).length).toBeLessThanOrEqual(asked.length);
    expect(spanish.turns.filter((turn) => turn.feature === "discovery:translate")).toHaveLength(1);
    for (const feature of ["discovery:opening-review@1", "discovery:clarify@1"]) {
      expect(spanish.turns.find((turn) => turn.feature === feature)?.system).toContain("in the language of their own words");
    }
  });
});

describe("plan only", () => {
  it("is marked from the first message", async () => {
    const app = await boot();
    expect((await app.send("Plan only: build me a to-do list app")).discovery?.planOnly).toBe(true);
  });

  it("said once the plan is ready needs no model, and nothing pushes a build", async () => {
    const app = await boot(() => ({}), "plan_preview");

    const noted = await app.send("only the plan please, no code");

    expect(noted.reply).toContain("plan only");
    expect(app.turns).toEqual([]);
    expect((await app.send("thanks")).reply).toContain("no code has been written");
  });
});

describe("a question typed while EF plans", () => {
  it("is put to the model with the real state of the change", async () => {
    const app = await boot((turn) => (turn.feature === "steering" ? { kind: "question", targets: [] } : {}), "plan_preview");

    await app.send("what step are you on?");

    const chat = app.turns.find((turn) => turn.feature === "phase:plan_preview");
    expect(chat?.system).toContain("Answer in the language of the person's message.");
  });
});

describe("a change typed while EF plans", () => {
  it("is shown as waiting, then as used", async () => {
    const profile = tempProfile("ef-change-prof-");
    const workspace = tempProfile("ef-change-ws-");
    cleanup.push(profile, workspace);
    const opened = openHarnessDatabases(globalDatabasePath(profile), stateDatabasePath(profile), "0.0.0");
    try {
      const projects = new ProjectRuntimeManager({ profileDir: profile, appVersion: "0.0.0", broker: opened.broker });
      await projects.createProject({ workspaceDir: workspace, title: "Change" });
      projects.setPhase("architecture");
      const runtime = projects.activeProject()!;
      const pipeline = { isRunning: () => false, stop: async () => undefined, retry: async () => undefined };

      const revised = await revisePlan({ runtime, text: "use dark mode", sorted: { kind: "change", targets: [] }, pipeline });

      expect(revised.reply).toContain("waiting until the new plan has it");
      expect(planChangeStates(runtime.stateDb)).toMatchObject([{ text: "use dark mode", state: "waiting" }]);
      expect(planningNote(runtime, true)).toContain('saved and waiting for the new plan: "use dark mode"');
      markPlanChangesUsed(runtime.stateDb, planChangeStates(runtime.stateDb).map((change) => change.id));
      expect(planChangeStates(runtime.stateDb)).toMatchObject([{ state: "used" }]);
      expect(planningNote(runtime, false)).toContain('now in the plan: "use dark mode"');
      projects.close();
    } finally {
      opened.broker.close();
      opened.project.close();
      opened.telemetry.close();
    }
  });
});
