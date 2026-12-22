// covers: AREA-UI — the Board tab reads harnessd's own board rows: every hold, the real wait, real steps, no made-up numbers
import { describe, expect, it } from "vitest";
import { boardModel } from "../../src/dashboard/board-cards.js";
import type { DaemonView } from "../../src/shell/types.js";
import { readBoardProjection } from "../../../daemon/src/cockpit/board-projection.js";

/** The daemon's real builder over a tiny stand-in database: the screen test then covers both sides of the wire. */
function projection(rows: { tasks: Record<string, unknown>[]; holds?: Record<string, unknown>[]; attempts?: Record<string, unknown>[]; edges?: Record<string, unknown>[] }) {
  const db = {
    prepare: (sql: string) => ({
      all: () =>
        sql.includes("FROM task_runtime") ? rows.tasks
        : sql.includes("FROM task_holds") ? (rows.holds ?? [])
        : sql.includes("FROM attempts") ? (rows.attempts ?? [])
        : sql.includes("depends_on") ? (rows.edges ?? [])
        : [],
      get: () => undefined,
    }),
  };
  return readBoardProjection(db as never, { nowMs: 200_000, spendByTask: new Map([["t2", 1_250_000]]), maxRetries: 2 });
}

const task = (id: string, state: string, holder: string | null = null) => ({
  task: id, feature: "f1", state, level: "Mid", holder_attempt: holder, submission_pending: 0, updated_rev: 1, title: `Task ${id}`,
});
const plan = {
  tasks: [{ taskId: "t2", featureId: "f1", title: "Task t2", level: "Mid", writeScope: ["src/a.ts"], band: "wave1" }],
  features: [{ id: "f1", title: "Sign in", dependsOn: [] }],
} as unknown as DaemonView["plan"];

describe("board cards", () => {
  const board = projection({
    tasks: [task("t1", "CODING", "a1"), task("t2", "CLEAN_VERIFY", "a2"), task("t3", "READY")],
    holds: [{ task: "t3", reason: "user_pause", source: "steering" }, { task: "t3", reason: "budget", source: "governor" }],
    attempts: [{ id: "a2", task: "t2", n: 2, connection: "vault", model: "deepseek-chat", runtime: "opencode", started_at: 10_000, ended_at: null, outcome: null }],
    edges: [{ task: "t3", dep: "t1", title: "Task t1" }],
  });
  const model = boardModel({ board, plan });
  const card = (id: string) => model.cards.find((c) => c.id === id)!;

  it("names the feature, joins the files from the plan and places each task in its lane", () => {
    expect(card("t2")).toMatchObject({ feature: "Sign in", writeScope: ["src/a.ts"], lane: "Verifying", model: "deepseek-chat", costLabel: "$1.25" });
    expect(card("t1")).toMatchObject({ lane: "Working", model: null, costLabel: null, elapsed: null });
    expect(card("t3").lane).toBe("Held");
  });

  it("shows every hold and the unfinished task it waits for", () => {
    expect(card("t3").reasons).toEqual(["On hold: user_pause (steering)", "On hold: budget (governor)", "Waiting for task Task t1"]);
  });

  it("shows the step, attempt and time instead of a percentage", () => {
    expect(card("t2").attempt).toBe(2);
    expect(card("t2").elapsed).toBe("3m 10s");
    expect(card("t2").steps.map((s) => s.state)).toEqual(["done", "now", "waiting", "waiting"]);
    expect(card("t3").steps).toEqual([]);
  });

  it("leaves limits unknown outside a build", () => {
    expect(model.workers).toBe("1/—");
    expect(model.runSlots).toBe("2/—");
  });

  it("does not show anyone working on a task when no build is running", () => {
    const stopped = boardModel({ board, plan, work: { planning: false, building: false } as DaemonView["work"] });
    const left = stopped.cards.find((c) => c.id === "t2")!;
    expect(left).toMatchObject({ lane: "Queued", elapsed: null, steps: [] });
    expect(left.reasons).toContain("Stopped part way. It starts again when the build resumes.");
    expect([stopped.workers, stopped.runSlots]).toEqual(["0/—", "0/—"]);
    const busy = boardModel({ board, plan, work: { planning: false, building: true } as DaemonView["work"] });
    expect(busy.cards.find((c) => c.id === "t2")!.lane).toBe("Verifying");
  });
});
