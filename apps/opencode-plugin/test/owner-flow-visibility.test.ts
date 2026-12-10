import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HarnessdBrainModel } from "../src/server/brain-model.js";
import type { HarnessdClient, HarnessdEvent } from "../src/server/harnessd/client.js";
import { wireLiveSurfaces } from "../src/server/live-wiring.js";
import { ProjectMap } from "../src/server/project-map.js";
import { EfTurns, type Storage, type TurnOutcome } from "../src/server/turn.js";

// B5.2: the owner's flow, end to end, through the real brain model, the real live wiring (live-wiring.ts: milestone feed,
// planning follow, Canvas auto-open, native retry dedupe), real LiveProgress and thinking stream. Only the harnessd client
// and the transport that starts a scripted turn are fakes. The transcript is what OpenCode would show: the reasoning and
// text deltas the brain model streams, in order.

const PROJECT = "p1";
const SESSION = "ses-1";
const noopLog = () => undefined;

function memoryStorage(): Storage {
  const map = new Map<string, unknown>();
  return {
    get: async (key) => map.get(key),
    set: async (key, value) => {
      map.set(key, value);
    },
  };
}

/** A recording harnessd: `on`/`off` keep the event listeners, `call` answers the few RPCs the flow makes. */
class FakeHarnessd {
  readonly listeners = new Set<(event: HarnessdEvent) => void>();
  readonly calls: string[] = [];
  sequence = 0;
  catchingUp = false;
  connected = true;
  projectScope = null;
  chatReply = "Generating architecture and plan…";
  readonly on = (_event: string, listener: (event: HarnessdEvent) => void): void => {
    this.listeners.add(listener);
  };
  readonly off = (_event: string, listener: (event: HarnessdEvent) => void): void => {
    this.listeners.delete(listener);
  };
  readonly call = async (method: string): Promise<unknown> => {
    this.calls.push(method);
    if (method === "projects.summary") {
      return { projects: [{ projectId: PROJECT, workspaceDir: "/repo", title: "Repo", phase: "discovering" }] };
    }
    if (method === "chat.send") return { accepted: true, reply: this.chatReply };
    return {};
  };
  emit(type: string, payload: Record<string, unknown>): void {
    const event = { seq: (this.sequence += 1), type, payload, projectId: PROJECT } as HarnessdEvent;
    for (const listener of [...this.listeners]) listener(event);
  }
  asClient(): HarnessdClient {
    return this as unknown as HarnessdClient;
  }
}

/** Lets the asynchronous turns (the follow, the stream reads) run to their next wait. */
async function flush(): Promise<void> {
  for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

interface Harness {
  readonly fake: FakeHarnessd;
  readonly model: HarnessdBrainModel;
  readonly live: { stop(): void };
  readonly transcript: string[];
  readonly questions: string[];
  readonly canvasOpens: string[];
  readonly planForms: string[];
  readonly retryForms: string[];
  readonly drains: Array<Promise<void>>;
  /** One user message through the model; resolves when its stream has ended. */
  say(text: string): Promise<void>;
}

function harness(): Harness {
  const fake = new FakeHarnessd();
  const client = fake.asClient();
  const projects = new ProjectMap(client, "/repo", noopLog);
  const turns = new EfTurns(client, projects, memoryStorage(), noopLog);
  const model = new HarnessdBrainModel("brain", client, turns, noopLog);
  const transcript: string[] = [];
  const questions: string[] = [];
  const canvasOpens: string[] = [];
  const planForms: string[] = [];
  const retryForms: string[] = [];
  const drains: Array<Promise<void>> = [];

  const drain = async (sessionID: string, text: string): Promise<void> => {
    const { stream } = await model.doStream({
      prompt: [{ role: "user", content: [{ type: "text", text }] }],
      headers: { "x-opencode-session-id": sessionID },
    });
    const reader = stream.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      const part = value as { type: string; delta?: string; toolName?: string; input?: string };
      if (part.type === "reasoning-delta" || part.type === "text-delta") transcript.push(part.delta ?? "");
      if (part.type === "tool-call") questions.push(`${part.toolName ?? ""} ${part.input ?? ""}`);
    }
  };

  // The transport the plugin's speak() uses: it starts a scripted turn on the session. Here the turn is drained directly.
  const speak = async (sessionID: string, outcome: TurnOutcome): Promise<void> => {
    turns.scripted.set(sessionID, outcome);
    const done = drain(sessionID, "[EF] reply");
    drains.push(done);
    await done;
  };

  const live = wireLiveSurfaces({
    client,
    turns,
    sessions: () => projects.sessionIDs,
    projectId: () => PROJECT,
    accepts: (event) => event.projectId === PROJECT,
    post: async () => undefined,
    speak,
    costUsd: () => null,
    log: noopLog,
    openPanel: (panel) => {
      canvasOpens.push(panel);
    },
    emitMilestone: () => undefined,
    offerPlanForm: async (sessionID) => {
      planForms.push(sessionID);
    },
    offerRetryForm: async (_sessionID, _seq, text) => {
      retryForms.push(text);
    },
  });

  return {
    fake,
    model,
    live,
    transcript,
    questions,
    canvasOpens,
    planForms,
    retryForms,
    drains,
    say: (text) => drain(SESSION, text),
  };
}

let clock = 1_700_000_000_000;

beforeEach(() => {
  clock = 1_700_000_000_000;
  vi.spyOn(Date, "now").mockImplementation(() => clock);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the owner's flow, end to end (BUG visibility)", () => {
  it("shows every stage, the architecture thinking, the drafting ticks, all tasks and files, the Canvas once, and the end", async () => {
    const h = harness();
    await h.say("make the product");
    expect(h.transcript.join("")).toContain("Generating architecture and plan");

    // Expanding the spec, then research.
    h.fake.emit("pipeline.stage", { stage: "discovery", status: "complete" });
    await flush();
    h.fake.emit("pipeline.stage", { stage: "spec_expansion", status: "started" });
    await flush();
    h.fake.emit("pipeline.activity", { stage: "spec_expansion", kind: "step", text: "Drafting the product spec" });
    await flush();
    h.fake.emit("pipeline.stage", { stage: "spec_expansion", status: "complete", elapsedMs: 4000 });
    await flush();
    h.fake.emit("pipeline.stage", { stage: "research", status: "started" });
    await flush();
    h.fake.emit("pipeline.activity", { stage: "research", kind: "step", text: "Reading the competitor notes" });
    await flush();
    h.fake.emit("pipeline.stage", { stage: "research", status: "complete", elapsedMs: 6000 });
    await flush();

    // Architecture: a call with prose reasoning and structured JSON output that streams as drafts.
    h.fake.emit("pipeline.stage", { stage: "architecture", status: "started" });
    await flush();
    h.fake.emit("model.thinking.started", { callId: "arch-1", label: "Architecture", role: "architect", stage: "architecture" });
    await flush();
    h.fake.emit("model.thinking.delta", { callId: "arch-1", textDelta: "Thinking about the service boundaries first. " });
    await flush();
    for (let chunk = 1; chunk <= 3; chunk += 1) {
      clock += 16_000;
      h.fake.emit("model.thinking.delta", {
        callId: "arch-1",
        attempt: 1,
        structured: true,
        outputDelta: `{"components": [{"id": "api-${chunk}", "name": "API part ${chunk}"}, `,
      });
      await flush();
    }
    h.fake.emit("model.thinking.delta", { callId: "arch-1", textDelta: "Considering a queue between the API and the workers so bursts do not drop work. " });
    await flush();
    h.fake.emit("model.thinking.completed", { callId: "arch-1", elapsedMs: 9000, reasoningTokens: 800, outputTokens: 600 });
    await flush();
    h.fake.emit("canvas.architecture.published", { projectId: PROJECT, workItemId: "w1", revisionId: "r1", nodeCount: 12, edgeCount: 20 });
    await flush();
    h.fake.emit("pipeline.stage", { stage: "architecture", status: "complete", workItemId: "w1", nodeCount: 12, edgeCount: 20, elapsedMs: 30000 });
    await flush();

    // Planning: features, then many task calls (about 300k characters of reasoning, past the turn cap), then tasks,
    // a file and a check after the cap.
    h.fake.emit("pipeline.stage", { stage: "planning", status: "started" });
    await flush();
    for (let index = 1; index <= 3; index += 1) {
      h.fake.emit("pipeline.activity", { stage: "planning", kind: "feature", text: `Planning feature ${index} of 3`, index, total: 3 });
      await flush();
    }
    for (let k = 1; k <= 60; k += 1) {
      const callId = `plan-${k}`;
      h.fake.emit("model.thinking.started", { callId, label: "Task author", role: "planner", stage: "planning" });
      h.fake.emit("model.thinking.delta", { callId, textDelta: `Working through task call ${k}: ${"x".repeat(4_900)} end ${k}.` });
      if (k % 10 === 0) {
        const task = k / 10;
        h.fake.emit("pipeline.activity", { stage: "planning", kind: "task", text: `Writing task ${task} of 5: Task ${task}`, index: task, total: 5 });
      }
      if (k === 55) h.fake.emit("pipeline.activity", { stage: "planning", kind: "file", path: "docs/tasks.md" });
      if (k === 56) h.fake.emit("pipeline.activity", { stage: "planning", kind: "check", text: "Checking the traceability of every feature" });
      h.fake.emit("model.thinking.completed", { callId, elapsedMs: 1000, reasoningTokens: 900, outputTokens: 100 });
      await flush();
    }
    h.fake.emit("pipeline.plan_preview", { stage: "planning", status: "complete" });
    await Promise.all(h.drains);

    const text = h.transcript.join("");
    const lines = text.split("\n");

    // (a) every stage name appears.
    for (const stage of ["Expanding the spec", "Researching", "Writing the architecture", "Planning the tasks"]) {
      expect(text).toContain(stage);
    }
    // (b) architecture thinking prose appears, and no raw JSON.
    expect(text).toContain("Considering a queue between the API and the workers");
    expect(text).not.toContain('{"');
    // (c) at least one drafting tick with a token estimate.
    expect(text).toMatch(/drafting… ~\d+ tokens so far/);
    // (d) all five task lines and the file and check lines, after the reasoning cap.
    for (let task = 1; task <= 5; task += 1) expect(lines.some((line) => line.includes(`Writing task ${task} of 5`))).toBe(true);
    expect(lines.some((line) => line.includes("Wrote docs/tasks.md"))).toBe(true);
    expect(lines.some((line) => line.includes("Checking the traceability"))).toBe(true);
    // (e) no progress line is written twice.
    const progress = lines.filter((line) => /^(Writing task|Planning feature|Wrote |Checking the traceability|Architecture ready|Expanding the spec|Researching|Writing the architecture|Planning the tasks)/.test(line));
    for (const line of new Set(progress)) expect(progress.filter((other) => other === line)).toHaveLength(1);
    // (f) the Canvas opened exactly once.
    expect(h.canvasOpens).toEqual(["canvas"]);
    // (g) the plan ending.
    expect(text).toContain("The plan is ready");

    h.live.stop();
  });

  it("a stall in planning names the stage, shows the retry card, and shows no native retry form", async () => {
    const h = harness();
    await h.say("make the product");

    h.fake.emit("pipeline.stage", { stage: "planning", status: "started" });
    await flush();
    h.fake.emit("pipeline.activity", { stage: "planning", kind: "feature", text: "Planning feature 1 of 3", index: 1, total: 3 });
    await flush();
    h.fake.emit("pipeline.failed", { stage: "planning", message: "Stalled: no progress for 10 minutes." });
    await Promise.all(h.drains);

    const text = h.transcript.join("");
    expect(text).toContain("Planning stopped at planning: Stalled: no progress for 10 minutes.");
    expect(text).toContain("/retry");
    expect(h.questions.some((question) => question.includes("Retry from where it stopped"))).toBe(true);
    expect(h.retryForms).toEqual([]);
    h.live.stop();
  });
});
