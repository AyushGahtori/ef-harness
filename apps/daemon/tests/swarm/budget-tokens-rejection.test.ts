// covers: AREA-SWARM — budget.updated carries a lifetime token count; a rejected event logs why (BUG-042)
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bindSwarmEvents, openProjectStateDb, type ProjectStateDb } from "@ef-harness/db";
import type { SwarmEvent } from "@ef-harness/shared-contracts";
import { SwarmEventEmitter, initialSwarmRunState } from "../../src/swarm/index.js";
import { fakeClock, tempRoot, type TempRoot } from "./support.js";

const PROJECT = "SwarmBudgetTokensTest";

interface LogLine {
  readonly level: string;
  readonly message: string;
  readonly fields?: Record<string, unknown>;
}

let root: TempRoot;
let stateDb: ProjectStateDb | null = null;
let logs: LogLine[];

beforeEach(() => {
  root = tempRoot("swarm-budget-tokens-");
  logs = [];
});

afterEach(() => {
  if (stateDb && !stateDb.isClosed()) stateDb.close();
  stateDb = null;
  root.cleanup();
});

function emitterFor(): SwarmEventEmitter {
  stateDb = openProjectStateDb({ projectId: PROJECT, rootDir: root.rootDir });
  const clock = fakeClock(1_000);
  return new SwarmEventEmitter({
    projectId: PROJECT,
    repo: bindSwarmEvents(stateDb),
    state: initialSwarmRunState(),
    now: clock.now,
    timers: clock.timers,
    actionIntervalMs: 250,
    log: (level, message, fields) => logs.push({ level, message, ...(fields ? { fields } : {}) }),
  });
}

function budget(tokens: number): SwarmEvent {
  return { t: "budget.updated", at: 1, usedUsd: 1.5, limitUsd: 10, tokens };
}

describe("budget.updated token count", () => {
  it("accepts a project lifetime count above one million tokens", () => {
    const emitter = emitterFor();

    const envelope = emitter.emit(budget(2_000_000));

    expect(envelope).not.toBeNull();
    expect(logs.filter((line) => line.message === "swarm.event_rejected")).toEqual([]);
  });

  it("still rejects a negative count, and logs the validation message", () => {
    const emitter = emitterFor();

    const envelope = emitter.emit(budget(-1));

    expect(envelope).toBeNull();
    const rejected = logs.filter((line) => line.message === "swarm.event_rejected");
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.fields).toMatchObject({ t: "budget.updated", reason: "invalid" });
    const message = String(rejected[0]!.fields?.message ?? "");
    expect(message).toContain("tokens");
    expect(message.length).toBeLessThanOrEqual(300);
  });
});
