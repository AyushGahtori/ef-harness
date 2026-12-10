// covers: AREA-DB — an operation id that repeats is applied once
import { describe, expect, it } from "vitest";
import { dedupableOpId, isCounterStyleOpId, OpDeduper, requestHash } from "../../src/durable/op-dedupe.js";
import { ThinkingCheckpointer, CHECKPOINT_EVERY_CHARS } from "../../src/durable/thinking-checkpoint.js";
import { useTestClock } from "@ef-harness/test-kit/clock.js";

function makeLog() {
  const rows = new Map<string, { hash: string; result: unknown }>();
  return {
    rows,
    read: (opId: string) => rows.get(opId) ?? null,
    write: (opId: string, _method: string, hash: string, result: unknown) => {
      rows.set(opId, { hash, result });
    },
  };
}

describe("op id classification", () => {
  it("treats the renderer's per-launch counters as not dedupable and real ids as dedupable", () => {
    for (const counter of ["chat-9001", "plan-9002", "ptf-9004", "discovery-answer-9003", "discovery-skip-12345"]) {
      expect(isCounterStyleOpId(counter)).toBe(true);
      expect(dedupableOpId({ op_id: counter })).toBeNull();
    }
    for (const real of ["msg_01HZX", "call_abc123", "7d9c5a52-3f0e-4a4e-9c86-9d1a56d1c2aa", "chat-9", "chat-abcd"]) {
      expect(isCounterStyleOpId(real)).toBe(false);
      expect(dedupableOpId({ op_id: real })).toBe(real);
    }
    expect(dedupableOpId({})).toBeNull();
    expect(dedupableOpId({ op_id: "  " })).toBeNull();
  });

  it("hashes the request without the op id", () => {
    expect(requestHash("m", { a: 1, op_id: "x" })).toBe(requestHash("m", { op_id: "y", a: 1 }));
    expect(requestHash("m", { a: 1 })).not.toBe(requestHash("m", { a: 2 }));
    expect(requestHash("m", { a: 1 })).not.toBe(requestHash("n", { a: 1 }));
  });
});

describe("OpDeduper", () => {
  const conflict = () => new Error("op_id conflict");

  it("runs the work once, joins a retry that arrives while it runs, and answers later retries from the log", async () => {
    const clock = useTestClock();
    const log = makeLog();
    const deduper = new OpDeduper(log, conflict);
    let runs = 0;
    let finish: (() => void) | null = null;
    const work = () =>
      new Promise<string>((resolve) => {
        runs += 1;
        finish = () => resolve("done");
      });
    const record = { op_id: "msg_1", text: "hi" };
    const first = deduper.run("chat.send", record, work);
    const second = deduper.run("chat.send", record, work);
    expect(deduper.has("msg_1")).toBe(true);
    await clock.advance(0);
    finish?.();
    expect(await first).toBe("done");
    expect(await second).toBe("done");
    expect(await deduper.run("chat.send", record, work)).toBe("done");
    expect(runs).toBe(1);
    expect(deduper.has("msg_1")).toBe(false);
  });

  it("reports a conflict when the same op id carries different parameters, in flight or after", async () => {
    const clock = useTestClock();
    const log = makeLog();
    const deduper = new OpDeduper(log, conflict);
    let finish: (() => void) | null = null;
    const running = deduper.run("m", { op_id: "a", x: 1 }, () => new Promise<number>((resolve) => (finish = () => resolve(1))));
    await expect(deduper.run("m", { op_id: "a", x: 2 }, async () => 2)).rejects.toThrow(/conflict/);
    await clock.advance(0);
    finish?.();
    await running;
    await expect(deduper.run("m", { op_id: "a", x: 3 }, async () => 3)).rejects.toThrow(/conflict/);
  });

  it("never dedupes counter ids or calls without an id", async () => {
    const deduper = new OpDeduper(makeLog(), conflict);
    let runs = 0;
    const work = async () => ++runs;
    await deduper.run("m", { op_id: "chat-9001" }, work);
    await deduper.run("m", { op_id: "chat-9001" }, work);
    await deduper.run("m", {}, work);
    expect(runs).toBe(3);
  });

  it("does not store a failed call, so the retry runs again", async () => {
    const log = makeLog();
    const deduper = new OpDeduper(log, conflict);
    let runs = 0;
    const work = async () => {
      runs += 1;
      if (runs === 1) throw new Error("provider down");
      return "ok";
    };
    await expect(deduper.run("m", { op_id: "r1" }, work)).rejects.toThrow("provider down");
    expect(await deduper.run("m", { op_id: "r1" }, work)).toBe("ok");
    expect(runs).toBe(2);
  });

  it("lets a retry join work that recovery adopted", async () => {
    const deduper = new OpDeduper(makeLog(), conflict);
    let resolveRecovery: (() => void) | null = null;
    const recovery = new Promise<unknown>((resolve) => (resolveRecovery = () => resolve("recovered")));
    deduper.adopt("op-r", "chat.send", recovery);
    let started = 0;
    const retry = deduper.run("chat.send", { op_id: "op-r", text: "t" }, async () => {
      started += 1;
      return "second run";
    });
    resolveRecovery?.();
    expect(await retry).toBe("recovered");
    expect(started).toBe(0);
  });

  it("answers from durable rows when the replay hook finds a finished turn", async () => {
    const deduper = new OpDeduper(makeLog(), conflict);
    let ran = false;
    const result = await deduper.run(
      "chat.send",
      { op_id: "done-1" },
      async () => {
        ran = true;
        return "fresh";
      },
      { persist: false, replay: async () => "from rows" },
    );
    expect(result).toBe("from rows");
    expect(ran).toBe(false);
  });
});

describe("ThinkingCheckpointer", () => {
  function delta(projectId: string, textDelta: string) {
    return {
      type: "model.thinking.delta" as const,
      payload: { callId: "c", projectId, stage: "chat" as const, textDelta, elapsedMs: 0 },
    };
  }

  it("saves live thinking every 2 KB or second, and once more when the turn ends", () => {
    let clock = 0;
    const saved: string[] = [];
    const checkpointer = new ThinkingCheckpointer({ checkpoint: (_op, patch) => saved.push(patch.thinking) }, () => clock);
    checkpointer.begin("p", "op-1");
    checkpointer.onActivity(delta("p", "a".repeat(100)));
    expect(saved).toHaveLength(0);
    clock = 1_500;
    checkpointer.onActivity(delta("p", "b"));
    expect(saved).toHaveLength(1);
    checkpointer.onActivity(delta("p", "c".repeat(CHECKPOINT_EVERY_CHARS)));
    expect(saved).toHaveLength(2);
    checkpointer.onActivity(delta("p", "tail"));
    checkpointer.end("p", "op-1");
    expect(saved).toHaveLength(3);
    expect(saved.at(-1)?.endsWith("tail")).toBe(true);
    checkpointer.onActivity(delta("p", "ignored after end"));
    expect(saved).toHaveLength(3);
  });

  it("ignores other projects and non-thinking events", () => {
    const saved: string[] = [];
    const checkpointer = new ThinkingCheckpointer({ checkpoint: (_op, patch) => saved.push(patch.thinking) });
    checkpointer.begin("p", "op-1");
    checkpointer.onActivity(delta("other", "x".repeat(5_000)));
    expect(saved).toHaveLength(0);
  });
});
