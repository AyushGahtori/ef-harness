// covers: EF Center plan B9 — Connections answers at once; a slow tool does not hold the others
import { describe, expect, it } from "vitest";
import type { CliProbeSnapshot, SubscriptionCliId } from "../../src/connections/cli-command-catalog.js";
import { ProbeCache, type CliCard, type ProbeSet } from "../../src/connections/quick-catalog.js";

const card = (id: SubscriptionCliId, status: CliCard["status"]) => ({ id, status, authDetail: "", probedAt: 0 }) as unknown as CliCard;
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function probes(cli: (id: SubscriptionCliId) => Promise<CliProbeSnapshot>): ProbeSet<string[], string[]> {
  return { ids: ["codex", "opencode"], placeholder: (id) => card(id, "checking"), cli, local: async () => [], models: async () => [] };
}

describe("quick connections catalog", () => {
  it("answers before any check ends, then fills each tool in as it finishes", async () => {
    let starts = 0;
    const set = probes((id) => {
      starts += 1;
      return id === "codex" ? Promise.resolve(card(id, "ready") as CliProbeSnapshot) : new Promise(() => {});
    });
    const cache = new ProbeCache<string[], string[]>(60_000);
    const first = cache.read(set, true);
    expect(first.clis.map((entry) => entry.status)).toEqual(["checking", "checking"]);
    expect(first.checking).toEqual(["codex", "opencode", "local"]);
    await tick();
    await tick();
    const second = cache.read(set, false);
    expect(second.clis.map((entry) => entry.status)).toEqual(["ready", "checking"]);
    expect(second.checking).toEqual(["opencode"]);
    // Reading again never starts a second check of a tool that is still being checked.
    cache.read(set, true);
    expect(starts).toBe(3);
  });

  it("says so as each tool's check ends, and never for the other checks", async () => {
    let told = 0;
    const set = probes((id) => (id === "codex" ? Promise.resolve(card(id, "ready") as CliProbeSnapshot) : Promise.reject(new Error("boom"))));
    const cache = new ProbeCache<string[], string[]>(60_000);
    cache.onSettled = () => {
      told += 1;
    };
    cache.read({ ...set, local: () => Promise.reject(new Error("no server")) }, true);
    await tick();
    await tick();
    expect(told).toBe(2);
  });

  it("marks a tool that fails or takes too long as Check failed", async () => {
    const set = probes((id) => (id === "codex" ? Promise.reject(new Error("boom")) : new Promise(() => {})));
    const cache = new ProbeCache<string[], string[]>(5);
    cache.read(set, true);
    await new Promise((resolve) => setTimeout(resolve, 30));
    const after = cache.read(set, false);
    expect(after.clis.map((entry) => [entry.status, entry.authDetail])).toEqual([
      ["check_failed", "boom"],
      ["check_failed", "The check took too long."],
    ]);
    expect(after.checking).toEqual([]);
  });
});
