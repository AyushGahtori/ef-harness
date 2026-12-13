import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HarnessdBrainModel } from "../src/server/brain-model.js";
import type { HarnessdClient, HarnessdEvent } from "../src/server/harnessd/client.js";
import { activityLine, architectureLine, LiveProgress } from "../src/server/live-progress.js";
import { PlanningFollower } from "../src/server/planning-follow.js";
import {
  CALL_THOUGHT_CHAR_CAP,
  DraftTicker,
  statusHeader,
  THOUGHT_CHAR_CAP,
  ThinkingStream,
  thoughtDelta,
} from "../src/server/thinking.js";
import type { EfTurns, TurnOutcome } from "../src/server/turn.js";

// A follower holds an idle timer until it is stopped.
const followers: PlanningFollower[] = [];
afterEach(() => {
  for (const follower of followers.splice(0)) follower.stop();
});

const ev = (type: string, payload: Record<string, unknown>, seq = 1): HarnessdEvent => ({ seq, type, payload }) as HarnessdEvent;

function collect() {
  const out: string[] = [];
  return { out, text: () => out.join(""), stream: new ThinkingStream((piece) => out.push(piece)) };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("caps: model text is capped, progress lines are not", () => {
  it("cuts one call's reasoning at its own cap, with one note, and a progress line still appears after 300k chars", () => {
    const { text, stream } = collect();
    stream.thought({ kind: "reasoning", text: "r".repeat(300_000), callId: "c1" });
    stream.line("Writing the overview section");
    expect(text()).toContain("Writing the overview section\n");
    expect(text().match(/\[more thinking from this call not shown\]/g)).toHaveLength(1);
    expect(text().length).toBeLessThan(CALL_THOUGHT_CHAR_CAP + 200);
  });

  it("gives each call its own allowance, and notes each capped call once", () => {
    const { text, stream } = collect();
    stream.thought({ kind: "reasoning", text: "a".repeat(9_000), callId: "c1" });
    stream.thought({ kind: "reasoning", text: "b".repeat(9_000), callId: "c1" });
    stream.thought({ kind: "reasoning", text: "short thought", callId: "c2" });
    expect(text().match(/\[more thinking from this call not shown\]/g)).toHaveLength(1);
    expect(text()).toContain("short thought");
  });

  it("stops model text at the turn cap with one note, and keeps writing status and progress lines", () => {
    const { text, stream } = collect();
    for (let call = 0; call < 40; call += 1) stream.thought({ kind: "reasoning", text: "x".repeat(CALL_THOUGHT_CHAR_CAP), callId: `c${String(call)}` });
    expect(text().match(/\[The rest of the thinking is not shown\.\]/g)).toHaveLength(1);
    expect(text().length).toBeLessThanOrEqual(THOUGHT_CHAR_CAP + 300);
    stream.thought({ kind: "reasoning", text: "never shown", callId: "late" });
    stream.line("Planning feature 3 of 12: Onboarding");
    expect(text()).not.toContain("never shown");
    expect(text()).toContain("Planning feature 3 of 12: Onboarding\n");
  });

  it("does not put two line breaks where one is enough, and writes a line at the start of a fresh piece", () => {
    const { text, stream } = collect();
    stream.line("First");
    stream.line("Second");
    stream.thought({ kind: "reasoning", text: "thinking" });
    stream.line("Third");
    expect(text()).toBe("First\nSecond\nthinking\nThird\n");
  });
});

describe("activity lines: what the model is doing now (pipeline.activity)", () => {
  it("writes the daemon's text, a file as Wrote <path> when it has no text, and counts only when the text lacks them", () => {
    expect(activityLine({ kind: "step", text: "Drew the data-flow diagram" })).toBe("Drew the data-flow diagram");
    expect(activityLine({ kind: "file", path: "docs/ARCHITECTURE.md" })).toBe("Wrote docs/ARCHITECTURE.md");
    expect(activityLine({ kind: "feature", text: "Onboarding", index: 3, total: 12 })).toBe("Step 3 of 12: Onboarding");
    expect(activityLine({ kind: "task", text: "Writing task 12 of 70: Swipe deck API", index: 12, total: 70 })).toBe(
      "Writing task 12 of 70: Swipe deck API",
    );
    expect(activityLine({ kind: "step" })).toBeNull();
  });

  it("shows in the Thinking header during a normal turn", () => {
    expect(statusHeader(ev("pipeline.activity", { stage: "architecture", kind: "step", text: "Designing the system components" }))).toBe(
      "Designing the system components",
    );
  });

  it("drops an exact repeat of the line just written, but not a different line in between", () => {
    const progress = new LiveProgress();
    const step = (text: string, seq: number) => progress.ingest(ev("pipeline.activity", { stage: "planning", kind: "task", text }, seq), 0);
    expect(step("Writing task 1 of 3: Login", 1)).toEqual(["Writing task 1 of 3: Login"]);
    expect(step("Writing task 1 of 3: Login", 2)).toEqual([]);
    expect(step("Checking the plan: every requirement has a task", 3)).toHaveLength(1);
    expect(step("Writing task 1 of 3: Login", 4)).toEqual(["Writing task 1 of 3: Login"]);
  });

  it("renders the architecture-ready event with its counts, and names /canvas", () => {
    expect(architectureLine({ nodeCount: 12, edgeCount: 20 })).toBe("Architecture ready: 12 components, 20 links. It is open in the Canvas panel (or type /canvas).");
    expect(architectureLine({})).toBe("Architecture ready. It is open in the Canvas panel (or type /canvas).");
    const progress = new LiveProgress();
    expect(progress.ingest(ev("canvas.architecture.published", { nodeCount: 3, edgeCount: 2 }), 0)).toEqual([
      "Architecture ready: 3 components, 2 links. It is open in the Canvas panel (or type /canvas).",
    ]);
  });
});

describe("DraftTicker: a structured call's hidden draft shows one throttled line", () => {
  it("writes at most one line every 15 s per call, with the drafted size as tokens, and clears on completion", () => {
    const ticker = new DraftTicker(15_000);
    ticker.observe(ev("model.thinking.started", { callId: "c1", label: "Architecture draft" }), 0);
    expect(ticker.blocked("c1", 400, 5_000)).toBeNull();
    expect(ticker.blocked("c1", 400, 14_999)).toBeNull();
    expect(ticker.blocked("c1", 400, 15_000)).toBe("Architecture draft: drafting… ~300 tokens so far");
    expect(ticker.blocked("c1", 400, 20_000)).toBeNull();
    expect(ticker.blocked("c1", 400, 30_000)).toBe("Architecture draft: drafting… ~500 tokens so far");
    ticker.observe(ev("model.thinking.completed", { callId: "c1" }), 31_000);
    // A call the ticker never saw start: its first tick is 15 s after its first blocked text, and it counts from zero.
    expect(ticker.blocked("c1", 4_000, 60_000)).toBeNull();
    expect(ticker.blocked("c1", 4_000, 75_000)).toBe("Model call: drafting… ~2000 tokens so far");
  });
});

describe("HarnessdBrainModel: the Thinking block during structured calls and follow turns", () => {
  const readAll = async (stream: ReadableStream<unknown>): Promise<Record<string, unknown>[]> => {
    const parts: Record<string, unknown>[] = [];
    const reader = stream.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return parts;
      parts.push(value as Record<string, unknown>);
    }
  };
  const reasoning = (parts: Record<string, unknown>[]): string =>
    parts
      .filter((part) => part.type === "reasoning-delta")
      .map((part) => String(part.delta))
      .join("");

  it("shows a throttled drafting line for a hidden JSON draft, never the JSON", async () => {
    let clock = 1_000;
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    const client = new EventEmitter() as unknown as HarnessdClient;
    let finish!: () => void;
    const turns = {
      streamOpened: () => undefined,
      streamClosed: () => undefined,
      scripted: new Map<string, TurnOutcome>(),
      chatTarget: null,
      userText: () => new Promise<TurnOutcome>((resolve) => (finish = () => resolve({ text: "ok" }))),
    } as unknown as EfTurns;
    const model = new HarnessdBrainModel("brain", client, turns, () => undefined);
    const { stream } = await model.doStream({
      prompt: [{ role: "user", content: [{ type: "text", text: "go" }] }],
      headers: { "x-opencode-session-id": "ses-draft" },
    });
    const emit = (event: HarnessdEvent) => (client as unknown as EventEmitter).emit("event", event);
    emit(ev("model.thinking.started", { callId: "c1", label: "Architecture draft" }));
    emit(ev("model.thinking.delta", { callId: "c1", textDelta: "", outputDelta: '{"criterion":' }));
    clock = 16_000;
    emit(ev("model.thinking.delta", { callId: "c1", textDelta: "", outputDelta: "a".repeat(399) }));
    clock = 17_000;
    emit(ev("model.thinking.delta", { callId: "c1", textDelta: "", outputDelta: "more draft" }));
    emit(ev("model.thinking.completed", { callId: "c1", status: "completed" }));
    finish();
    const text = reasoning(await readAll(stream));
    expect(text).toBe("Architecture draft: drafting… ~103 tokens so far\n");
    expect(text).not.toContain("criterion");
  });

  it("a busy chat turn that starts a run shows the stage start, a model call and an activity line, each once", async () => {
    const client = new EventEmitter() as unknown as HarnessdClient;
    let finish!: () => void;
    const turns = {
      streamOpened: () => undefined,
      streamClosed: () => undefined,
      scripted: new Map<string, TurnOutcome>(),
      chatTarget: null,
      userText: () => new Promise<TurnOutcome>((resolve) => (finish = () => resolve({ text: "ok" }))),
    } as unknown as EfTurns;
    const model = new HarnessdBrainModel("brain", client, turns, () => undefined);
    const { stream } = await model.doStream({
      prompt: [{ role: "user", content: [{ type: "text", text: "go" }] }],
      headers: { "x-opencode-session-id": "ses-normal" },
    });
    const emit = (event: HarnessdEvent) => (client as unknown as EventEmitter).emit("event", event);
    emit(ev("pipeline.stage", { stage: "architecture", status: "started" }));
    emit(ev("model.thinking.started", { callId: "c1", label: "Overview draft" }));
    emit(ev("pipeline.activity", { stage: "architecture", kind: "step", text: "Writing the overview section" }));
    emit(ev("pipeline.activity", { stage: "architecture", kind: "step", text: "Writing the overview section" }));
    emit(ev("model.thinking.completed", { callId: "c1", elapsedMs: 4_000, reasoningTokens: 10, outputTokens: 20, status: "completed" }));
    emit(ev("pipeline.activity", { stage: "architecture", kind: "file", path: "ARCHITECTURE.md" }));
    finish();
    expect(reasoning(await readAll(stream)).split("\n").filter((line) => line.length > 0)).toEqual([
      "Writing the architecture…",
      "Model call started: Overview draft",
      "Writing the overview section",
      "Model call finished: Overview draft in 4s (30 tokens, 30 total)",
      "Wrote ARCHITECTURE.md",
    ]);
  });

  it("prints each pipeline line once in a follow turn, and the LiveProgress lines are the only copy", async () => {
    const bus = new EventEmitter();
    const client = bus as unknown as HarnessdClient;
    const turns = {
      streamOpened: () => undefined,
      streamClosed: () => undefined,
      scripted: new Map<string, TurnOutcome>(),
      chatTarget: null,
      userText: () => Promise.resolve({ text: "unused" }),
    } as unknown as EfTurns;
    // A follow in the shape PlanningFollower builds: LiveProgress turns each event into lines, and the run ends on the plan.
    turns.scripted.set("ses-follow", {
      text: "",
      follow: {
        run: (write) =>
          new Promise<{ text: string }>((resolve) => {
            const progress = new LiveProgress();
            const onEvent = (event: HarnessdEvent) => {
              for (const line of progress.ingest(event, 0)) write(line);
              if (progress.result) {
                bus.off("event", onEvent);
                resolve({ text: "The plan is ready." });
              }
            };
            bus.on("event", onEvent);
          }),
      },
    });
    const model = new HarnessdBrainModel("brain", client, turns, () => undefined);
    const { stream } = await model.doStream({
      prompt: [{ role: "user", content: [{ type: "text", text: "go" }] }],
      headers: { "x-opencode-session-id": "ses-follow" },
    });
    bus.emit("event", ev("pipeline.stage", { stage: "planning", status: "started" }));
    bus.emit("event", ev("pipeline.activity", { stage: "planning", kind: "task", text: "Writing task 1 of 3: Login", index: 1, total: 3 }));
    bus.emit("event", ev("pipeline.activity", { stage: "planning", kind: "task", text: "Writing task 1 of 3: Login", index: 1, total: 3 }));
    bus.emit("event", ev("pipeline.activity", { stage: "planning", kind: "file", path: "PLAN.md" }));
    bus.emit("event", ev("canvas.architecture.published", { nodeCount: 4, edgeCount: 5 }));
    bus.emit("event", ev("pipeline.plan_preview", { taskCount: 3 }));
    const lines = reasoning(await readAll(stream)).split("\n").filter((line) => line.length > 0);
    expect(lines).toEqual([
      "Planning the tasks…",
      "Writing task 1 of 3: Login",
      "Wrote PLAN.md",
      "Architecture ready: 4 components, 5 links. It is open in the Canvas panel (or type /canvas).",
    ]);
  });
});

describe("PlanningFollower robustness", () => {
  it("opens the follow on a later running heartbeat once a busy chat turn has ended", () => {
    const bus = new EventEmitter();
    let busy = true;
    const outcomes: TurnOutcome[] = [];
    const follower = new PlanningFollower({
      client: bus as never,
      sessions: () => ["s1"],
      busy: () => busy,
      speak: async (_session, outcome) => void outcomes.push(outcome),
      accepts: () => true,
      log: () => undefined,
    });
    follower.start();
    followers.push(follower);
    bus.emit("event", ev("pipeline.stage", { stage: "planning", status: "started" }));
    bus.emit("event", ev("pipeline.stage", { stage: "planning", status: "running", elapsedMs: 5_000 }));
    expect(outcomes).toHaveLength(0);
    busy = false;
    bus.emit("event", ev("pipeline.stage", { stage: "planning", status: "running", elapsedMs: 10_000 }));
    expect(outcomes).toHaveLength(1);
    bus.emit("event", ev("pipeline.stage", { stage: "planning", status: "running", elapsedMs: 15_000 }));
    expect(outcomes).toHaveLength(1);
  });

  it("a follow that ends on a planning failure names the stage and the reason, and says how to retry", async () => {
    const bus = new EventEmitter();
    const outcomes: TurnOutcome[] = [];
    const follower = new PlanningFollower({
      client: bus as never,
      sessions: () => ["s1"],
      busy: () => false,
      speak: async (_session, outcome) => void outcomes.push(outcome),
      accepts: () => true,
      log: () => undefined,
    });
    follower.start();
    followers.push(follower);
    bus.emit("event", ev("pipeline.stage", { stage: "architecture", status: "started" }));
    const closing = outcomes[0]!.follow!.run(() => undefined);
    bus.emit("event", ev("pipeline.failed", { stage: "architecture", message: "the diagram did not validate" }));
    const closed = await closing;
    expect(closed.text).toContain("Planning stopped at architecture: the diagram did not validate");
    expect(closed.text).toContain("/retry");
  });
});
