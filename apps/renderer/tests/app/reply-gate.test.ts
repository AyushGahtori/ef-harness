// covers: AREA-UI — a reply is used only by the request that asked for it
import { describe, expect, it } from "vitest";
import { ReplyGate, replyTimeoutMs } from "../../src/shell/reply-gate.js";

describe("reply gate", () => {
  it("uses the newest request's reply when replies arrive in reverse order", () => {
    const gate = new ReplyGate();
    gate.expect("canvas.intent.impact", 1);
    gate.expect("canvas.intent.impact", 2);
    expect(gate.accepts("canvas.intent.impact", 2)).toBe(true);
    expect(gate.accepts("canvas.intent.impact", 1)).toBe(false);
  });

  it("ignores a reply that comes after the time limit", () => {
    const gate = new ReplyGate();
    gate.expect("canvas.intent.ask", 5);
    expect(gate.expire("canvas.intent.ask", 5)).toBe(true);
    expect(gate.accepts("canvas.intent.ask", 5)).toBe(false);
  });

  it("gives reads 10 seconds and tests a minute", () => {
    expect(replyTimeoutMs("connections.list")).toBe(10_000);
    expect(replyTimeoutMs("connections.testTarget")).toBe(60_000);
  });
});
