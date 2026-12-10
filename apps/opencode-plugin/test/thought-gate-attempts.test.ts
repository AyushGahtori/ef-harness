import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HarnessdBrainModel } from "../src/server/brain-model.js";
import type { HarnessdClient, HarnessdEvent } from "../src/server/harnessd/client.js";
import { StructuredOutputGate } from "../src/server/thought-gate.js";
import { thoughtDelta } from "../src/server/thinking.js";
import type { EfTurns, TurnOutcome } from "../src/server/turn.js";

/** The gate keys verdicts by call and attempt, trusts `structured`, and hides JSON-looking reasoning (BUG-033). */

const ev = (payload: Record<string, unknown>): HarnessdEvent => ({ seq: 1, type: "model.thinking.delta", payload }) as HarnessdEvent;

const allowed = (gate: StructuredOutputGate, payload: Record<string, unknown>): boolean => {
  const event = ev(payload);
  const delta = thoughtDelta(event);
  return delta !== null && gate.allows(delta, event);
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("StructuredOutputGate: the daemon's structured flag and the attempts", () => {
  it("structured:true blocks the draft even when its first chunk looks like prose", () => {
    const gate = new StructuredOutputGate();
    expect(allowed(gate, { callId: "s", attempt: 0, structured: true, outputDelta: "Here is the plan " })).toBe(false);
    expect(allowed(gate, { callId: "s", attempt: 0, outputDelta: "still the same structured call" })).toBe(false);
  });

  it("gives two attempts under one callId separate verdicts, in either order", () => {
    const gate = new StructuredOutputGate();
    expect(allowed(gate, { callId: "r", attempt: 0, outputDelta: '{"criterion":' })).toBe(false);
    expect(allowed(gate, { callId: "r", attempt: 1, outputDelta: "Plain draft for the retry." })).toBe(true);
    expect(allowed(gate, { callId: "q", attempt: 0, outputDelta: "Plain first try." })).toBe(true);
    expect(allowed(gate, { callId: "q", attempt: 1, outputDelta: '[{"retry":' })).toBe(false);
  });

  it("hides reasoning that is itself JSON, and keeps hiding its later chunks", () => {
    const gate = new StructuredOutputGate();
    expect(allowed(gate, { callId: "j", textDelta: '{"criterion":"data.entities"' })).toBe(false);
    expect(allowed(gate, { callId: "j", textDelta: ', "kind":"value"' })).toBe(false);
    expect(allowed(gate, { callId: "k", textDelta: '[{"a":1}]' })).toBe(false);
  });

  it("passes prose reasoning, including a later chunk that contains JSON", () => {
    const gate = new StructuredOutputGate();
    expect(allowed(gate, { callId: "p", textDelta: "Checking the entities." })).toBe(true);
    expect(allowed(gate, { callId: "p", textDelta: ' the config is {"inline": true}' })).toBe(true);
  });
});

describe("HarnessdBrainModel: a hidden structured draft feeds the drafting line", () => {
  it("counts blocked reasoning and blocked draft text for one throttled line, and never shows the JSON", async () => {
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
      headers: { "x-opencode-session-id": "ses-gate" },
    });
    const emit = (event: HarnessdEvent) => (client as unknown as EventEmitter).emit("event", event);
    emit({ seq: 2, type: "model.thinking.started", payload: { callId: "c1", label: "Architecture draft" } } as HarnessdEvent);
    emit(ev({ callId: "c1", attempt: 0, structured: true, textDelta: "", outputDelta: '{"criterion":' }));
    clock = 16_000;
    emit(ev({ callId: "c1", attempt: 0, structured: true, textDelta: "", outputDelta: "a".repeat(399) }));
    emit(ev({ callId: "c1", attempt: 0, structured: true, textDelta: "", outputDelta: "after the tick" }));
    emit({ seq: 3, type: "model.thinking.completed", payload: { callId: "c1", status: "completed" } } as HarnessdEvent);
    finish();

    const parts: Record<string, unknown>[] = [];
    const reader = stream.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value as Record<string, unknown>);
    }
    const reasoning = parts
      .filter((part) => part.type === "reasoning-delta")
      .map((part) => String(part.delta))
      .join("");
    // The tick fires when the 399-character chunk arrives, 15 s after the call started: 13 + 399 = 412 blocked characters, 103 tokens.
    // The chunk after it, in the same instant, is inside the throttle window and writes nothing.
    expect(reasoning).toBe("Architecture draft: drafting… ~103 tokens so far\n");
    expect(reasoning).not.toContain("criterion");
  });

  it("hides JSON-looking reasoning from the Thinking block, and ticks for it", async () => {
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
      headers: { "x-opencode-session-id": "ses-json-reasoning" },
    });
    const emit = (event: HarnessdEvent) => (client as unknown as EventEmitter).emit("event", event);
    emit({ seq: 2, type: "model.thinking.started", payload: { callId: "c2", label: "Task draft" } } as HarnessdEvent);
    emit(ev({ callId: "c2", attempt: 0, textDelta: '[{"task":"login"' }));
    emit(ev({ callId: "c2", attempt: 0, textDelta: "Checking the login task." }));
    clock = 16_000;
    emit(ev({ callId: "c2", attempt: 0, textDelta: "b".repeat(395) }));
    finish();

    const parts: Record<string, unknown>[] = [];
    const reader = stream.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value as Record<string, unknown>);
    }
    const reasoning = parts
      .filter((part) => part.type === "reasoning-delta")
      .map((part) => String(part.delta))
      .join("");
    // 16 + 24 + 395 = 435 blocked characters at the tick: 109 tokens.
    expect(reasoning).toBe("Task draft: drafting… ~109 tokens so far\n");
  });
});
