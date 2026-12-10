// covers: AREA-PLUGIN — the Thinking block never streams the raw JSON of a structured call (outputDelta), only reasoning and plain-text drafts
import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { HarnessdBrainModel } from "../src/server/brain-model.js";
import type { HarnessdClient, HarnessdEvent } from "../src/server/harnessd/client.js";
import { StructuredOutputGate } from "../src/server/thought-gate.js";
import { thoughtDelta } from "../src/server/thinking.js";
import type { EfTurns, TurnOutcome } from "../src/server/turn.js";

const ev = (payload: Record<string, unknown>): HarnessdEvent =>
  ({ seq: 1, type: "model.thinking.delta", payload }) as HarnessdEvent;

const allowed = (gate: StructuredOutputGate, payload: Record<string, unknown>): boolean => {
  const event = ev(payload);
  const delta = thoughtDelta(event);
  return delta !== null && gate.allows(delta, event);
};

describe("StructuredOutputGate", () => {
  it("blocks the raw JSON of a structured call, chunk by chunk, but passes its reasoning", () => {
    const gate = new StructuredOutputGate();
    expect(allowed(gate, { callId: "a", outputDelta: '{"criterion":"data.entities",' })).toBe(false);
    expect(allowed(gate, { callId: "a", outputDelta: '"kind":"value","evidence":[{"turn":' })).toBe(false);
    expect(allowed(gate, { callId: "a", textDelta: "Checking the entities." })).toBe(true);
  });

  it("blocks arrays and fenced JSON, and waits through leading whitespace", () => {
    const gate = new StructuredOutputGate();
    expect(allowed(gate, { callId: "arr", outputDelta: "[1,2" })).toBe(false);
    expect(allowed(gate, { callId: "fence", outputDelta: "```json\n{" })).toBe(false);
    expect(allowed(gate, { callId: "ws", outputDelta: "  \n" })).toBe(false);
    expect(allowed(gate, { callId: "ws", outputDelta: '  {"a":1}' })).toBe(false);
    expect(allowed(gate, { callId: "ws", outputDelta: '"more"' })).toBe(false);
  });

  it("passes a plain-text draft in full, including later chunks that look like JSON", () => {
    const gate = new StructuredOutputGate();
    expect(allowed(gate, { callId: "t", outputDelta: "Here is the plan " })).toBe(true);
    expect(allowed(gate, { callId: "t", outputDelta: '{"inline": true}' })).toBe(true);
  });

  it("trusts an explicit structured or json flag even when the text looks plain", () => {
    const gate = new StructuredOutputGate();
    expect(allowed(gate, { callId: "s", structured: true, outputDelta: "plain looking" })).toBe(false);
    expect(allowed(gate, { callId: "s", outputDelta: "still blocked" })).toBe(false);
    expect(allowed(gate, { callId: "j", json: true, outputDelta: "x" })).toBe(false);
  });

  it("decides per call, so one structured call does not silence the next plain one", () => {
    const gate = new StructuredOutputGate();
    expect(allowed(gate, { callId: "one", outputDelta: "{" })).toBe(false);
    expect(allowed(gate, { callId: "two", outputDelta: "Readable draft" })).toBe(true);
  });

  it("stays bounded over many calls", () => {
    const gate = new StructuredOutputGate();
    for (let index = 0; index < 500; index += 1) expect(allowed(gate, { callId: `c${index}`, outputDelta: "{" })).toBe(false);
    expect(allowed(gate, { callId: "c0", outputDelta: "Plain now" })).toBe(true);
  });
});

function turnsDouble(finish: () => Promise<TurnOutcome>): EfTurns {
  return { scripted: new Map<string, TurnOutcome>(), chatTarget: null, userText: () => finish(), streamOpened: () => undefined, streamClosed: () => undefined } as unknown as EfTurns;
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

describe("HarnessdBrainModel Thinking block with a structured call", () => {
  it("shows only the status header when the call streams JSON, and no JSON at all", async () => {
    const client = new EventEmitter() as unknown as HarnessdClient;
    let finish!: () => void;
    const turns = turnsDouble(
      () =>
        new Promise<TurnOutcome>((resolve) => {
          finish = () => resolve({ text: "Done." });
        }),
    );
    const model = new HarnessdBrainModel("brain", client, turns, () => undefined);
    const { stream } = await model.doStream({
      prompt: [{ role: "user", content: [{ type: "text", text: "go" }] }],
      headers: { "x-opencode-session-id": "ses-json" },
    });
    const emit = (event: HarnessdEvent) => (client as unknown as EventEmitter).emit("event", event);
    emit({ seq: 5, type: "discovery.activity", payload: { active: true, label: "Thinking — Checking your answers..." } } as HarnessdEvent);
    emit(ev({ callId: "c1", textDelta: "", outputDelta: '{"criterion":"data.entities","kind":"value",' }));
    emit(ev({ callId: "c1", textDelta: "", outputDelta: '"evidence":[{"turn":2}]}' }));
    finish();
    const parts = await readAll(stream);
    const reasoning = parts
      .filter((part) => part.type === "reasoning-delta")
      .map((part) => String(part.delta))
      .join("");
    expect(reasoning).toBe("Checking your answers\n");
    expect(reasoning).not.toContain("criterion");
  });

  it("still streams a plain-text draft and real reasoning", async () => {
    const client = new EventEmitter() as unknown as HarnessdClient;
    let finish!: () => void;
    const turns = turnsDouble(
      () =>
        new Promise<TurnOutcome>((resolve) => {
          finish = () => resolve({ text: "ok" });
        }),
    );
    const model = new HarnessdBrainModel("brain", client, turns, () => undefined);
    const { stream } = await model.doStream({
      prompt: [{ role: "user", content: [{ type: "text", text: "go" }] }],
      headers: { "x-opencode-session-id": "ses-plain" },
    });
    const emit = (event: HarnessdEvent) => (client as unknown as EventEmitter).emit("event", event);
    emit(ev({ callId: "p1", outputDelta: "Drafting a short " }));
    emit(ev({ callId: "p1", outputDelta: "summary." }));
    finish();
    const parts = await readAll(stream);
    const reasoning = parts
      .filter((part) => part.type === "reasoning-delta")
      .map((part) => String(part.delta))
      .join("");
    expect(reasoning).toBe("Drafting a short summary.");
  });
});
