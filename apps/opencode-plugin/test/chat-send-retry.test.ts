import { describe, expect, it, vi } from "vitest";
import type { HarnessdClient } from "../src/server/harnessd/client.js";
import { ProjectMap } from "../src/server/project-map.js";
import { EfTurns, type Storage } from "../src/server/turn.js";

// B8.4: a chat message that the connection dropped on, or that harnessd did not take while it starts again, is sent again
// with the SAME op id for up to 60 s. Any other error is reported at once.

const noopLog = () => undefined;

function memoryStorage(): Storage {
  const map = new Map<string, unknown>();
  return {
    get: async (key) => map.get(key),
    set: async (key, value) => {
      map.set(key, value);
    },
  };
}

/** A client whose chat.send answers each entry of `sends` in turn: an Error is thrown, anything else is the answer. */
function client(sends: Array<unknown | Error>) {
  const sendParams: Array<Record<string, unknown>> = [];
  let index = 0;
  const instance = {
    connected: true,
    sequence: 1,
    projectScope: null,
    call: vi.fn(async (method: string, params: Record<string, unknown> = {}) => {
      if (method === "projects.summary") {
        return { projects: [{ projectId: "proj-1", workspaceDir: "/repo", title: "Repo", phase: "discovering" }] };
      }
      if (method === "chat.send") {
        sendParams.push(params);
        const next = sends[Math.min(index, sends.length - 1)];
        index += 1;
        if (next instanceof Error) throw next;
        return next;
      }
      return {};
    }),
    on: vi.fn(),
    off: vi.fn(),
    registerHost: vi.fn(),
  };
  return { client: instance as unknown as HarnessdClient, sendParams };
}

function turnsFor(c: HarnessdClient): EfTurns {
  const turns = new EfTurns(c, new ProjectMap(c, "/repo", noopLog), memoryStorage(), noopLog);
  turns.sendRetryDelayMs = 0;
  turns.sleep = async () => undefined;
  return turns;
}

describe("chat send is queued while the backend is busy (B8.4)", () => {
  it("retries a dropped connection with the same op id, then delivers", async () => {
    const { client: c, sendParams } = client([new Error("connection closed"), new Error("connection closed"), { reply: "done" }]);
    const outcome = await turnsFor(c).userText("ses-1", "hello", "op-9");
    expect(sendParams).toHaveLength(3);
    expect(new Set(sendParams.map((p) => p.op_id))).toEqual(new Set(["op-9"]));
    expect(outcome.transient).not.toBe(true);
  });

  it("retries a harnessd that is starting again", async () => {
    const { client: c, sendParams } = client([new Error("harnessd is starting again"), { reply: "done" }]);
    const outcome = await turnsFor(c).userText("ses-1", "hello", "op-10");
    expect(sendParams).toHaveLength(2);
    expect(outcome.transient).not.toBe(true);
  });

  it("does not retry an error that says what went wrong", async () => {
    const { client: c, sendParams } = client([new Error("rpc.invalid: text is required")]);
    const outcome = await turnsFor(c).userText("ses-1", "hello", "op-11");
    expect(sendParams).toHaveLength(1);
    expect(outcome.transient).toBe(true);
  });

  it("gives up after the 60 s window and tells the person to send it again", async () => {
    const { client: c, sendParams } = client([new Error("connection closed")]);
    const turns = turnsFor(c);
    let clock = 0;
    turns.now = () => clock;
    turns.sleep = async (ms: number) => {
      clock += ms;
    };
    turns.sendRetryDelayMs = 20_000;
    const outcome = await turns.userText("ses-1", "hello", "op-12");
    // Attempts at 0, 20 s, 40 s, 60 s: the window closes at 60 s.
    expect(sendParams.length).toBeGreaterThanOrEqual(3);
    expect(sendParams.length).toBeLessThanOrEqual(5);
    expect(outcome.transient).toBe(true);
    expect(outcome.text).toMatch(/send/i);
  });
});
