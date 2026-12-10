import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import type { HarnessdClient, HarnessdEvent } from "../src/server/harnessd/client.js";
import { HarnessdBrainModel } from "../src/server/brain-model.js";
import { CALL_THOUGHT_CHAR_CAP, headerText, redactThought, statusHeader, THOUGHT_CHAR_CAP, ThinkingStream, thoughtDelta } from "../src/server/thinking.js";
import type { EfTurns, TurnOutcome } from "../src/server/turn.js";

const ev = (type: string, payload: Record<string, unknown>, extra: Record<string, unknown> = {}): HarnessdEvent =>
  ({ seq: 1, type, payload, ...extra }) as HarnessdEvent;

const collect = () => {
  const out: string[] = [];
  return { out, text: () => out.join(""), stream: new ThinkingStream((text) => out.push(text)) };
};

describe("status header: the one-line status above the thoughts", () => {
  it("drops the Thinking prefix and the dots, and capitalises the first letter", () => {
    expect(headerText("Thinking — Preparing your next question...")).toBe("Preparing your next question");
    expect(headerText("Thinking — Saving your answer & updating decisions...")).toBe("Saving your answer & updating decisions");
    expect(headerText("Thinking — Generating custom architecture questions…")).toBe("Generating custom architecture questions");
    expect(headerText("   ")).toBe("");
  });

  it("reads a discovery status event and a started pipeline stage, and nothing else", () => {
    expect(statusHeader(ev("discovery.activity", { active: true, label: "Thinking — Preparing your next question..." }))).toBe(
      "Preparing your next question",
    );
    expect(statusHeader(ev("discovery.activity", { active: false, label: "Thinking — Preparing your next question..." }))).toBeNull();
    expect(statusHeader(ev("pipeline.stage", { stage: "spec_expansion", status: "started" }))).toBe("Starting spec expansion");
    expect(statusHeader(ev("pipeline.stage", { stage: "spec_expansion", status: "complete" }))).toBeNull();
    expect(statusHeader(ev("spend.updated", {}))).toBeNull();
  });
});

describe("thoughtDelta: the model's own text from harnessd", () => {
  it("reads the reasoning text, and falls back to the streamed draft text", () => {
    expect(thoughtDelta(ev("model.thinking.delta", { textDelta: "Let me check the stack." }))).toEqual({
      kind: "reasoning",
      text: "Let me check the stack.",
    });
    expect(thoughtDelta(ev("model.thinking.delta", { textDelta: "", outputDelta: '{"q":' }))).toEqual({ kind: "output", text: '{"q":' });
  });

  it("reads nothing from an event with no text (the output counter alone) or from other event types", () => {
    expect(thoughtDelta(ev("model.thinking.delta", { textDelta: "", outputChars: 120 }))).toBeNull();
    expect(thoughtDelta(ev("model.thinking.started", { label: "discovery" }))).toBeNull();
  });
});

describe("redactThought: no secret reaches the transcript", () => {
  it("masks common key shapes and keeps the rest of the sentence", () => {
    const sample = "Use sk-abcdefghijklmnop1234 and AIzaSyD0123456789abcdefghijklmnopqrstu then Bearer abcdef.ghijkl.mnopqr";
    const out = redactThought(sample);
    expect(out).not.toContain("sk-abcdefghijklmnop1234");
    expect(out).not.toContain("AIzaSyD0123456789");
    expect(out).not.toContain("abcdef.ghijkl");
    expect(out).toContain("Use [redacted key] and");
    expect(redactThought("api_key = hunter2value")).toBe("api_key = [redacted]");
    expect(redactThought("The plan has three tasks.")).toBe("The plan has three tasks.");
  });
});

describe("ThinkingStream: header, then the model's thoughts", () => {
  it("writes the status as a header line, then the thoughts in arrival order", () => {
    const { text, stream } = collect();
    stream.status("Preparing your next question");
    stream.thought({ kind: "reasoning", text: "The user picked Postgres." });
    stream.thought({ kind: "reasoning", text: " So the next question is about backups." });
    expect(text()).toBe("Preparing your next question\nThe user picked Postgres. So the next question is about backups.");
  });

  it("writes a new status on its own line, and does not repeat the same status", () => {
    const { text, stream } = collect();
    stream.status("Starting discovery");
    stream.status("Starting discovery");
    stream.thought({ kind: "reasoning", text: "Reading the brief." });
    stream.status("Saving your answer & updating decisions");
    stream.thought({ kind: "reasoning", text: "Recording it." });
    expect(text()).toBe("Starting discovery\nReading the brief.\nSaving your answer & updating decisions\nRecording it.");
  });

  it("shows streamed draft text only when the provider streams no reasoning", () => {
    const draft = collect();
    draft.stream.status("Preparing your next question");
    draft.stream.thought({ kind: "output", text: '{"question": "Who' });
    draft.stream.thought({ kind: "output", text: ' uses it?"}' });
    expect(draft.text()).toBe('Preparing your next question\n{"question": "Who uses it?"}');

    const mixed = collect();
    mixed.stream.thought({ kind: "reasoning", text: "Thinking it through." });
    mixed.stream.thought({ kind: "output", text: "draft that must not show" });
    expect(mixed.text()).toBe("Thinking it through.");
  });

  it("redacts every piece it writes", () => {
    const { text, stream } = collect();
    stream.thought({ kind: "reasoning", text: "Key is sk-abcdefghijklmnop1234." });
    expect(text()).toBe("Key is [redacted key].");
  });

  it("stops one call at its own cap with one note, instead of growing without limit", () => {
    const { out, stream } = collect();
    stream.thought({ kind: "reasoning", text: "x".repeat(THOUGHT_CHAR_CAP) });
    stream.thought({ kind: "reasoning", text: "more" });
    stream.thought({ kind: "reasoning", text: "even more" });
    expect(out.filter((piece) => piece.includes("not shown"))).toHaveLength(1);
    expect(out.join("")).not.toContain("even more");
    expect(out.join("").length).toBeLessThan(CALL_THOUGHT_CHAR_CAP + 100);
  });
});

/** An EfTurns stand-in: the brain model only reads `scripted`, `userText` and `chatTarget` from it. */
function turnsDouble(finish: () => Promise<TurnOutcome>): EfTurns {
  return {
    scripted: new Map<string, TurnOutcome>(),
    chatTarget: null,
    userText: () => finish(),
    streamOpened: () => undefined,
    streamClosed: () => undefined,
  } as unknown as EfTurns;
}

async function readAll(stream: ReadableStream<unknown>): Promise<Record<string, unknown>[]> {
  const parts: Record<string, unknown>[] = [];
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return parts;
    parts.push(value as Record<string, unknown>);
  }
}

const reasoningText = (parts: Record<string, unknown>[]): string =>
  parts
    .filter((part) => part.type === "reasoning-delta")
    .map((part) => String(part.delta))
    .join("");

describe("HarnessdBrainModel: the reasoning block carries the model's real thinking", () => {
  it("streams the status header and then harnessd's thinking deltas as reasoning, before the reply", async () => {
    const client = new EventEmitter() as unknown as HarnessdClient;
    let finish!: () => void;
    const turns = turnsDouble(
      () =>
        new Promise<TurnOutcome>((resolve) => {
          finish = () => resolve({ text: "Next: who uses it?" });
        }),
    );
    const model = new HarnessdBrainModel("brain", client, turns, () => undefined);
    const { stream } = await model.doStream({
      prompt: [{ role: "user", content: [{ type: "text", text: "Build a habit tracker" }] }],
      headers: { "x-opencode-session-id": "ses-1" },
    });
    const emit = (event: HarnessdEvent) => (client as unknown as EventEmitter).emit("event", event);
    emit(ev("discovery.activity", { active: true, label: "Thinking — Preparing your next question..." }, { seq: 10 }));
    emit(ev("model.thinking.delta", { callId: "c1", projectId: "p1", stage: "chat", textDelta: "The user wants a habit tracker." }, { seq: 10 }));
    emit(ev("model.thinking.delta", { callId: "c1", projectId: "p1", stage: "chat", textDelta: " Ask who uses it first." }, { seq: 10 }));
    finish();
    const parts = await readAll(stream);
    expect(reasoningText(parts)).toBe("Preparing your next question\nThe user wants a habit tracker. Ask who uses it first.");
    const types = parts.map((part) => part.type);
    expect(types.indexOf("reasoning-start")).toBeLessThan(types.indexOf("reasoning-delta"));
    expect(types.indexOf("reasoning-end")).toBeLessThan(types.indexOf("text-start"));
    expect(parts.find((part) => part.type === "text-delta")?.delta).toBe("Next: who uses it?");
  });

  it("leaves out thinking of another project", async () => {
    const client = new EventEmitter() as unknown as HarnessdClient;
    let finish!: () => void;
    const turns = turnsDouble(
      () =>
        new Promise<TurnOutcome>((resolve) => {
          finish = () => resolve({ text: "ok" });
        }),
    );
    const model = new HarnessdBrainModel("brain", client, turns, () => undefined, (event) => event.projectId === "mine");
    const { stream } = await model.doStream({
      prompt: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
      headers: { "x-opencode-session-id": "ses-2" },
    });
    const emit = (event: HarnessdEvent) => (client as unknown as EventEmitter).emit("event", event);
    emit(ev("model.thinking.delta", { textDelta: "not mine" }, { seq: 3, projectId: "theirs" }));
    emit(ev("model.thinking.delta", { textDelta: "mine" }, { seq: 3, projectId: "mine" }));
    finish();
    const parts = await readAll(stream);
    expect(reasoningText(parts)).toBe("mine");
  });

  it("removes its listener when the turn ends", async () => {
    const client = new EventEmitter() as unknown as HarnessdClient;
    const turns = turnsDouble(async () => ({ text: "done" }));
    const model = new HarnessdBrainModel("brain", client, turns, () => undefined);
    const { stream } = await model.doStream({
      prompt: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
      headers: { "x-opencode-session-id": "ses-3" },
    });
    await readAll(stream);
    expect((client as unknown as EventEmitter).listenerCount("event")).toBe(0);
  });
});
