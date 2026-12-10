// covers: AREA-CONTRACTS — context.updated carries the decision readiness behind its fill
import { describe, expect, it } from "vitest";
import { decodeSwarmEvent } from "../src/swarm-events.js";

const base = {
  t: "context.updated",
  at: 1,
  fill: 0.4,
  items: [{ id: "spec.md", kind: "spec", title: "Spec", tokens: 250, updatedAt: 1 }],
};

describe("context.updated carries the decision readiness behind its fill", () => {
  it("decodes readiness as settled of total and keeps it on the decoded event", () => {
    const decoded = decodeSwarmEvent({ ...base, readiness: { settled: 8, total: 20 } });
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.event).toMatchObject({ t: "context.updated", readiness: { settled: 8, total: 20 } });
  });

  it("still decodes a context.updated without readiness (older writers)", () => {
    const decoded = decodeSwarmEvent(base);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.event).not.toHaveProperty("readiness");
  });

  it("rejects negative or fractional readiness counts", () => {
    expect(decodeSwarmEvent({ ...base, readiness: { settled: -1, total: 20 } }).ok).toBe(false);
    expect(decodeSwarmEvent({ ...base, readiness: { settled: 1.5, total: 20 } }).ok).toBe(false);
  });
});
