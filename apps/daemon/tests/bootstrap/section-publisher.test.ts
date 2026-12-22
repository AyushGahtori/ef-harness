import type { StatePatch } from "@ef-harness/shared-contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SectionPublisher, sectionsForEvent } from "../../src/bootstrap/section-publisher.js";

describe("live section patches", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function publisher(values: Map<string, unknown>) {
    const sent: StatePatch[] = [];
    const subject = new SectionPublisher({
      build: (projectId, section) => values.get(`${projectId}/${section}`),
      publish: (patch) => sent.push(patch),
      intervalMs: 250,
      settleMs: 2_000,
    });
    return { subject, sent };
  }

  it("sends a change within 250 ms, once, with a rising revision per project and section", async () => {
    const values = new Map<string, unknown>([["p1/work", { building: true }], ["p2/work", { building: false }]]);
    const { subject, sent } = publisher(values);

    subject.mark("p1", ["work"]);
    subject.mark("p1", ["work"]);
    await vi.advanceTimersByTimeAsync(249);
    expect(sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent).toEqual([{ projectId: "p1", section: "work", rev: 1, value: { building: true } }]);

    values.set("p1/work", { building: false });
    subject.mark("p1", ["work"]);
    subject.mark("p2", ["work"]);
    await vi.advanceTimersByTimeAsync(250);
    expect(sent.slice(1).map((patch) => [patch.projectId, patch.rev])).toEqual([["p1", 2], ["p2", 1]]);
    expect(subject.revisionsFor("p1")).toEqual({ work: 2 });
  });

  it("sends nothing when nothing changed, and nothing at all while idle", async () => {
    const { subject, sent } = publisher(new Map([["p1/work", { building: false }]]));
    subject.mark("p1", ["work"]);
    await vi.advanceTimersByTimeAsync(3_000);
    subject.mark("p1", ["work"]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sent).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("looks again after things settle, so a flag that flips after the last event still arrives", async () => {
    const values = new Map<string, unknown>([["p1/work", { planning: true }]]);
    const { subject, sent } = publisher(values);
    subject.mark("p1", ["work"]);
    await vi.advanceTimersByTimeAsync(250);
    values.set("p1/work", { planning: false });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(sent.at(-1)?.value).toEqual({ planning: false });
  });

  it("skips a section that cannot be built and keeps sending the others", async () => {
    const sent: StatePatch[] = [];
    const subject = new SectionPublisher({
      build: (_projectId, section) => {
        if (section === "git") throw new Error("no repository");
        return section === "xray" ? undefined : { ok: true };
      },
      publish: (patch) => sent.push(patch),
    });
    subject.mark("p1", ["git", "xray", "work"]);
    await vi.advanceTimersByTimeAsync(250);
    expect(sent.map((patch) => patch.section)).toEqual(["work"]);
    subject.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("maps build and planning events to the parts of the screen they change", () => {
    expect(sectionsForEvent("build.task_started")).toEqual(expect.arrayContaining(["board", "work", "runtime", "governor", "inbox"]));
    expect(sectionsForEvent("pipeline.failed")).toEqual(expect.arrayContaining(["work", "plan"]));
    expect(sectionsForEvent("spend.updated")).toEqual(["models"]);
    expect(sectionsForEvent("chat.delta")).toEqual([]);
  });
});
