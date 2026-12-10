// covers: AREA-DB — a chat.send retried with the same op id runs its turn once: a retry during the turn joins it, a retry after it finished returns the stored reply, and a conflicting retry is refused
import { describe, expect, it } from "vitest";
import { OpDeduper } from "../../src/durable/op-dedupe.js";

/** The options sendChat passes: nothing stored in the operations table; the reply comes back from the turn rows. */
function chatTurns() {
  const turns = new Map<string, { status: "streaming" | "complete" | "failed"; text: string }>();
  const written: string[] = [];
  const deduper = new OpDeduper(
    {
      read: () => null,
      write: (opId) => {
        written.push(opId);
      },
    },
    () => new Error("op conflict"),
  );
  const replay = (opId: string) => async () => {
    const turn = turns.get(opId);
    return turn?.status === "complete" ? { accepted: true, replayed: true, reply: turn.text } : null;
  };
  return { deduper, turns, written, replay };
}

const params = (text: string) => ({ op_id: "msg-123", project: "p1", text, clauses: [] });

describe("chat.send retried with the same op id", () => {
  it("joins the turn that is still running: the model runs once and both callers get its reply", async () => {
    const { deduper, turns, replay } = chatTurns();
    let modelCalls = 0;
    const work = async () => {
      modelCalls += 1;
      turns.set("msg-123", { status: "streaming", text: "" });
      await new Promise((resolve) => setTimeout(resolve, 20));
      turns.set("msg-123", { status: "complete", text: "the reply" });
      return { accepted: true, reply: "the reply" };
    };
    const first = deduper.run("chat.send", params("hi"), work, { persist: false, replay: replay("msg-123") });
    const retry = deduper.run("chat.send", params("hi"), work, { persist: false, replay: replay("msg-123") });
    const [a, b] = await Promise.all([first, retry]);
    expect(modelCalls).toBe(1);
    expect(a).toEqual({ accepted: true, reply: "the reply" });
    expect(b).toBe(a);
  });

  it("after the turn finished, a retry returns the stored reply and runs nothing, with no operations-table write", async () => {
    const { deduper, turns, written, replay } = chatTurns();
    let modelCalls = 0;
    turns.set("msg-123", { status: "complete", text: "stored reply" });
    const retry = await deduper.run(
      "chat.send",
      params("hi"),
      async () => {
        modelCalls += 1;
        return { accepted: true, reply: "second run" };
      },
      { persist: false, replay: replay("msg-123") },
    );
    expect(modelCalls).toBe(0);
    expect(retry).toEqual({ accepted: true, replayed: true, reply: "stored reply" });
    expect(written).toEqual([]);
  });

  it("a turn that failed is not replayed: the retry runs it again", async () => {
    const { deduper, turns, replay } = chatTurns();
    let modelCalls = 0;
    await expect(
      deduper.run(
        "chat.send",
        params("hi"),
        async () => {
          modelCalls += 1;
          turns.set("msg-123", { status: "failed", text: "" });
          throw new Error("provider timeout");
        },
        { persist: false, replay: replay("msg-123") },
      ),
    ).rejects.toThrow("provider timeout");
    const again = await deduper.run(
      "chat.send",
      params("hi"),
      async () => {
        modelCalls += 1;
        return { accepted: true, reply: "second try" };
      },
      { persist: false, replay: replay("msg-123") },
    );
    expect(modelCalls).toBe(2);
    expect(again).toEqual({ accepted: true, reply: "second try" });
  });

  it("a finished turn answers a retry with different text by replaying the first reply, never a second turn", async () => {
    const { deduper, turns, replay } = chatTurns();
    turns.set("msg-123", { status: "complete", text: "stored reply" });
    await expect(
      deduper.run("chat.send", params("different"), async () => ({ accepted: true, reply: "x" }), {
        persist: false,
        replay: replay("msg-123"),
      }),
    ).resolves.toEqual({ accepted: true, replayed: true, reply: "stored reply" });
  });
});
