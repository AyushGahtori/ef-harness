// covers: AREA-CONN — snapshot epoch invalidates stale cached prompts
import { describe, expect, it } from "vitest";
import { diffSnapshots, ProjectSnapshotEpochs, renderSnapshotDelta, snapshotRevisionOf } from "../../src/models/snapshot-epoch.js";

const HOUR = 60 * 60_000;

function call(
  epochs: ProjectSnapshotEpochs,
  body: unknown,
  options: { stream?: string; historyLength?: number; now?: number; projectId?: string } = {},
) {
  return epochs.resolve({
    projectId: options.projectId ?? "p1",
    stream: options.stream ?? "discovery",
    current: { revision: snapshotRevisionOf(body), body },
    historyLength: options.historyLength ?? 1,
    now: options.now ?? 1_000,
    ttlMs: HOUR,
  });
}

describe("diffSnapshots", () => {
  it("is empty for equal data whatever the key order", () => {
    expect(diffSnapshots({ a: 1, b: [1, 2] }, { b: [1, 2], a: 1 })).toEqual([]);
  });

  it("reports adds, replaces and removes by key, sorted and deterministic", () => {
    const ops = diffSnapshots({ decisions: { stack: "react", db: "sqlite" } }, { decisions: { stack: "vue", auth: "none" } });
    expect(ops).toEqual([
      { op: "add", path: "/decisions/auth", value: "none" },
      { op: "remove", path: "/decisions/db" },
      { op: "replace", path: "/decisions/stack", value: "vue" },
    ]);
  });

  it("matches list items by id so appending one item is one small op", () => {
    const before = { features: [{ id: "A", t: 1 }, { id: "B", t: 2 }] };
    const after = { features: [{ id: "B", t: 2 }, { id: "A", t: 1 }, { id: "C", t: 3 }] };
    expect(diffSnapshots(before, after)).toEqual([{ op: "add", path: "/features/id=C", value: { id: "C", t: 3 } }]);
  });

  it("renders the same bytes for the same step", () => {
    const ops = diffSnapshots({ a: 1 }, { a: 2 });
    expect(renderSnapshotDelta("r1", "r2", ops)).toBe(renderSnapshotDelta("r1", "r2", ops));
    expect(renderSnapshotDelta("r1", "r2", ops)).toContain('<snapshot_delta revision="r2" previous="r1">');
  });
});

describe("ProjectSnapshotEpochs", () => {
  const v0 = { decisions: {} };
  const v1 = { decisions: { stack: "react" } };
  const v2 = { decisions: { stack: "react", db: "sqlite" } };

  it("keeps the first snapshot as the baseline and appends each later change as a delta", () => {
    const epochs = new ProjectSnapshotEpochs();
    const first = call(epochs, v0, { historyLength: 1 });
    expect(first).toMatchObject({ rebaselined: true, reason: "first", deltas: [] });

    const second = call(epochs, v1, { historyLength: 3, now: 2_000 });
    expect(second.rebaselined).toBe(false);
    expect(second.snapshot).toEqual(first.snapshot);
    expect(second.deltas).toHaveLength(1);
    expect(second.deltas[0]).toMatchObject({ revision: snapshotRevisionOf(v1), atHistoryIndex: 3 });

    const third = call(epochs, v2, { historyLength: 5, now: 3_000 });
    expect(third.snapshot).toEqual(first.snapshot);
    // The earlier delta keeps the same bytes and position, the new one comes after it.
    expect(third.deltas[0]).toEqual(second.deltas[0]);
    expect(third.deltas.map((d) => d.atHistoryIndex)).toEqual([3, 5]);
  });

  it("adds nothing when the snapshot did not change", () => {
    const epochs = new ProjectSnapshotEpochs();
    call(epochs, v1);
    const again = call(epochs, { decisions: { stack: "react" } }, { now: 2_000 });
    expect(again.deltas).toEqual([]);
    expect(again.rebaselined).toBe(false);
  });

  it("gives every stream of the project the same baseline, with its own deltas", () => {
    const epochs = new ProjectSnapshotEpochs();
    const discovery = call(epochs, v0, { stream: "discovery" });
    call(epochs, v1, { stream: "discovery", now: 2_000, historyLength: 2 });
    const chat = call(epochs, v1, { stream: "chat", now: 3_000, historyLength: 4 });
    expect(chat.snapshot).toEqual(discovery.snapshot);
    // The chat stream first saw the project after the decision: its delta is placed at its own history end.
    expect(chat.deltas).toHaveLength(1);
    expect(chat.deltas[0]!.atHistoryIndex).toBe(4);
  });

  it("keeps projects apart", () => {
    const epochs = new ProjectSnapshotEpochs();
    const a = call(epochs, v1, { projectId: "a" });
    const b = call(epochs, v2, { projectId: "b" });
    expect(a.snapshot).not.toEqual(b.snapshot);
  });

  it("re-baselines when the cache has gone cold and there are changes", () => {
    const epochs = new ProjectSnapshotEpochs();
    call(epochs, v0, { now: 0 });
    call(epochs, v1, { now: 1_000, historyLength: 2 });
    const later = call(epochs, v2, { now: 1_000 + HOUR + 1, historyLength: 4 });
    expect(later).toMatchObject({ rebaselined: true, reason: "cold", deltas: [] });
    expect(later.snapshot.body).toEqual(v2);
  });

  it("does not re-baseline after a gap when nothing changed", () => {
    const epochs = new ProjectSnapshotEpochs();
    const first = call(epochs, v1, { now: 0 });
    const later = call(epochs, v1, { now: 5 * HOUR });
    expect(later.rebaselined).toBe(false);
    expect(later.snapshot).toEqual(first.snapshot);
  });

  it("re-baselines at a compaction boundary", () => {
    const epochs = new ProjectSnapshotEpochs();
    call(epochs, v0);
    call(epochs, v1, { now: 2_000, historyLength: 2 });
    epochs.compact("p1");
    const next = call(epochs, v2, { now: 3_000, historyLength: 3 });
    expect(next).toMatchObject({ rebaselined: true, reason: "compaction", deltas: [] });
  });

  it("re-baselines when the deltas outgrow the baseline, but not on a small baseline's first answers", () => {
    const big = { decisions: Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`criterion.${String(i)}`, "x".repeat(40)])) };
    const epochs = new ProjectSnapshotEpochs({ maxDeltaRatio: 0.15, deltaFloorChars: 500 });
    call(epochs, big, { now: 0 });
    let grown: Record<string, string> = { ...big.decisions };
    let result = call(epochs, big, { now: 1, historyLength: 1 });
    let step = 0;
    while (!result.rebaselined && step < 100) {
      step += 1;
      grown = { ...grown, [`new.${String(step)}`]: "y".repeat(60) };
      result = call(epochs, { decisions: grown }, { now: 1 + step, historyLength: 1 + step });
    }
    expect(result.reason).toBe("size");
    expect(result.deltas).toEqual([]);
    // 15% of an ~10k baseline is ~1.5k chars: it takes a number of answers, not one.
    expect(step).toBeGreaterThan(3);

    const small = new ProjectSnapshotEpochs();
    call(small, v0, { now: 0 });
    for (let i = 1; i <= 5; i += 1) {
      const out = call(small, { decisions: { [`k${String(i)}`]: "v" } }, { now: i, historyLength: i });
      expect(out.rebaselined).toBe(false);
    }
  });

  it("starts over for a stream whose history was cut", () => {
    const epochs = new ProjectSnapshotEpochs();
    call(epochs, v0, { historyLength: 5 });
    call(epochs, v1, { now: 2, historyLength: 7 });
    const cut = call(epochs, v1, { now: 3, historyLength: 2 });
    expect(cut.deltas).toHaveLength(1);
    expect(cut.deltas[0]!.atHistoryIndex).toBe(2);
  });
});
