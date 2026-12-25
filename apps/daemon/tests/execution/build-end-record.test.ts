/** However a build ends, the backend keeps the end, and the chat can take it once. */
import { describe, expect, it } from "vitest";
import { claimBuildEnd, holdBuildEnd, noteBuildEvent, settleBuildEnd } from "../../src/execution/build-end-record.js";

function fakeDb() {
  const meta = new Map<string, string>();
  return { getMeta: (key: string) => meta.get(key) ?? null, setMeta: (key: string, value: string) => void meta.set(key, value) };
}

/** Claimed and said at once, as a chat that posts does. */
function takeBuildEnd(db: ReturnType<typeof fakeDb>) {
  const end = claimBuildEnd(db, { dead: false }, 0);
  if (end === null) return null;
  const { id, ...rest } = end;
  settleBuildEnd(db, id);
  return rest;
}

const ev = (type: string, payload: Record<string, unknown> = {}) => ({ type, payload });
const started = ev("pipeline.stage", { stage: "coding", status: "started" });

describe("the kept end of a build", () => {
  it("is given once, with why each task failed", () => {
    const db = fakeDb();
    expect(takeBuildEnd(db)).toBeNull();
    noteBuildEvent(db, started);
    noteBuildEvent(db, ev("build.task_failed", { taskId: "T-1", reason: "empty_candidate_diff" }));
    noteBuildEvent(db, ev("build.completed", { status: "failed" }));
    expect(takeBuildEnd(db)).toEqual({ type: "build.completed", payload: { status: "failed" }, failures: { "T-1": "empty_candidate_diff" } });
    expect(takeBuildEnd(db)).toBeNull();
  });

  it("is kept for a build that stopped before it wrote code", () => {
    const db = fakeDb();
    noteBuildEvent(db, ev("build.failed", { step: "checks", message: "The build stopped before any code was written." }));
    expect(takeBuildEnd(db)?.type).toBe("build.failed");
  });

  it("is kept for a build the backend died in the middle of, and not for an idle backend", () => {
    const idle = fakeDb();
    noteBuildEvent(idle, ev("recovery.unexpected_end", { message: "The last session ended unexpectedly." }));
    expect(takeBuildEnd(idle)).toBeNull();
    const building = fakeDb();
    noteBuildEvent(building, started);
    noteBuildEvent(building, ev("recovery.unexpected_end", { message: "The last session ended unexpectedly." }));
    expect(takeBuildEnd(building)?.type).toBe("recovery.unexpected_end");
  });

  it("forgets an older end once a new build runs, and starts its failures afresh", () => {
    const db = fakeDb();
    noteBuildEvent(db, ev("build.task_failed", { taskId: "old", reason: "refusal" }));
    noteBuildEvent(db, ev("build.completed", { status: "failed" }));
    noteBuildEvent(db, started);
    expect(takeBuildEnd(db)).toBeNull();
    noteBuildEvent(db, ev("build.completed", { status: "completed" }));
    expect(takeBuildEnd(db)?.failures).toEqual({});
  });

  it("stays kept until the line is posted, and is nobody else's meanwhile", () => {
    const db = fakeDb();
    noteBuildEvent(db, ev("build.completed", { status: "failed" }));
    const window = { dead: false };
    expect(claimBuildEnd(db, window, 0)?.type).toBe("build.completed");
    expect(claimBuildEnd(db, { dead: false }, 1_000)).toBeNull();
    expect(claimBuildEnd(db, window, 1_000)).toBeNull();
    window.dead = true;
    const next = claimBuildEnd(db, { dead: false }, 2_000);
    expect(next?.type).toBe("build.completed");
    settleBuildEnd(db, next!.id);
    expect(claimBuildEnd(db, { dead: false }, 3_000)).toBeNull();
  });

  it("is offered again when the line was never posted, and a late answer for an older end clears nothing", () => {
    const db = fakeDb();
    noteBuildEvent(db, ev("build.completed", {}));
    const window = { dead: false };
    const first = claimBuildEnd(db, window, 0)!;
    expect(claimBuildEnd(db, window, 61_000)?.id).toBe(first.id);
    noteBuildEvent(db, ev("build.failed", {}));
    settleBuildEnd(db, first.id);
    expect(claimBuildEnd(db, { dead: false }, 70_000)?.type).toBe("build.failed");
  });
});

describe("a claim that is renewed", () => {
  it("holds past a minute for the window that renews it, and for no other", () => {
    const db = fakeDb();
    noteBuildEvent(db, ev("build.failed", { message: "stopped" }));
    const first = { dead: false };
    const second = { dead: false };
    const { id } = claimBuildEnd(db, first, 0)!;
    holdBuildEnd(db, second, id, 50_000);
    holdBuildEnd(db, first, id, 50_000);
    expect(claimBuildEnd(db, second, 100_000)).toBeNull();
    expect(claimBuildEnd(db, second, 111_000)).not.toBeNull();
  });
});
