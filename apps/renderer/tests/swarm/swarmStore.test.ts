import { describe, expect, it } from "vitest";
import type { SwarmEvent } from "@ef-harness/shared-contracts";
import {
  announcementFor,
  createSwarmStore,
  initialSwarmState,
  PANEL_TABS,
  reduceSwarmState,
  type SwarmState,
} from "../../src/swarm/store/swarmStore.js";
import { reduce } from "../../src/swarm/store/reducer.js";
import { createSwarmModel } from "../../src/swarm/store/model.js";
import { envelope, PROJECT, T0 } from "./fixtures.js";

const NOW = T0 + 60_000;

function spawn(id: string, handle: string, at: number = T0): SwarmEvent {
  return { t: "worker.spawned", at, worker: { id, handle, hueSlot: 1, role: "builder", model: "model-z", threadId: null } };
}

function budget(seq: number): SwarmEvent {
  return { t: "budget.updated", at: T0 + seq, usedUsd: seq, limitUsd: 0, tokens: seq };
}

/** A connected state with the given events applied in order from seq 1, as the live path would apply them. */
function connected(events: SwarmEvent[]): SwarmState {
  let state = reduceSwarmState(initialSwarmState(NOW), { type: "reset", projectId: PROJECT, now: NOW });
  state = reduceSwarmState(state, { type: "sync", connection: "live", hydrating: false });
  return reduceSwarmState(state, {
    type: "events",
    origin: "backfill",
    items: events.map((event, index) => envelope(index + 1, event)),
  });
}

describe("swarmStore: initial and reset", () => {
  it("starts with no project, paused, an empty model, and the Head curious", () => {
    const state = initialSwarmState(NOW);
    expect(state.ui.projectId).toBeNull();
    expect(state.ui.connection).toBe("paused");
    expect(state.ui.activeTab).toBe("overview");
    expect(state.ui.mood.mood).toBe("curious");
    expect(state.model.lastSeq).toBe(0);
  });

  it("reset to a project is reconnecting and hydrating until the backfill finishes", () => {
    const state = reduceSwarmState(connected([budget(1)]), { type: "reset", projectId: "other", now: NOW });
    expect(state.ui.projectId).toBe("other");
    expect(state.ui.connection).toBe("reconnecting");
    expect(state.ui.hydrating).toBe(true);
    expect(state.model.lastSeq).toBe(0);
  });

  it("reset to no project is paused and not hydrating", () => {
    const state = reduceSwarmState(connected([budget(1)]), { type: "reset", projectId: null, now: NOW });
    expect(state.ui.connection).toBe("paused");
    expect(state.ui.hydrating).toBe(false);
  });

  it("reset clears the selection and the announcement", () => {
    let state = connected([spawn("w1", "builder"), { t: "phase.completed", at: T0, phase: "discovery" }]);
    state = reduceSwarmState(state, { type: "select", workerId: "w1" });
    expect(state.ui.selectedWorkerId).toBe("w1");
    state = reduceSwarmState(state, { type: "reset", projectId: PROJECT, now: NOW });
    expect(state.ui.selectedWorkerId).toBeNull();
    expect(state.ui.announcement).toBeNull();
  });
});

describe("swarmStore: title, sync and tab", () => {
  it("a title change that does not change the title returns the same state", () => {
    const state = reduceSwarmState(initialSwarmState(NOW), { type: "title", projectTitle: "Reef" });
    expect(reduceSwarmState(state, { type: "title", projectTitle: "Reef" })).toBe(state);
  });

  it("sync with nothing new returns the same state", () => {
    const state = connected([]);
    expect(reduceSwarmState(state, { type: "sync", connection: "live", hydrating: false })).toBe(state);
  });

  it("sync sets the connection and hydrating flags", () => {
    const state = reduceSwarmState(connected([]), { type: "sync", connection: "reconnecting", hydrating: true });
    expect(state.ui.connection).toBe("reconnecting");
    expect(state.ui.hydrating).toBe(true);
  });

  it("selecting the active tab again returns the same state, and the five tabs are in order", () => {
    const state = initialSwarmState(NOW);
    expect(reduceSwarmState(state, { type: "tab", tab: "overview" })).toBe(state);
    expect(reduceSwarmState(state, { type: "tab", tab: "board" }).ui.activeTab).toBe("board");
    expect(PANEL_TABS).toEqual(["overview", "board", "members", "graph", "context"]);
  });
});

describe("swarmStore: selection", () => {
  it("selects a live worker", () => {
    const state = reduceSwarmState(connected([spawn("w1", "builder")]), { type: "select", workerId: "w1" });
    expect(state.ui.selectedWorkerId).toBe("w1");
  });

  it("selecting an unknown worker selects All instead", () => {
    const state = reduceSwarmState(connected([spawn("w1", "builder")]), { type: "select", workerId: "nobody" });
    expect(state.ui.selectedWorkerId).toBeNull();
  });

  it("clears the selection when the selected worker is removed", () => {
    let state = reduceSwarmState(connected([spawn("w1", "builder")]), { type: "select", workerId: "w1" });
    state = reduceSwarmState(state, {
      type: "events",
      origin: "live",
      items: [envelope(2, { t: "worker.removed", at: T0 + 1, id: "w1" })],
    });
    expect(state.ui.selectedWorkerId).toBeNull();
  });
});

describe("swarmStore: announcements", () => {
  it("a live phase completion announces the phase", () => {
    const state = reduceSwarmState(connected([]), {
      type: "events",
      origin: "live",
      items: [envelope(1, { t: "phase.completed", at: T0, phase: "spec" })],
    });
    expect(state.ui.announcement).toEqual({ id: 1, text: "Phase Spec complete" });
  });

  it("the same phase completion replayed from backfill is not announced", () => {
    const state = reduceSwarmState(connected([]), {
      type: "events",
      origin: "backfill",
      items: [envelope(1, { t: "phase.completed", at: T0, phase: "spec" })],
    });
    expect(state.ui.announcement).toBeNull();
  });

  it("a duplicate live event does not announce again", () => {
    const event: SwarmEvent = { t: "phase.completed", at: T0, phase: "spec" };
    let state = reduceSwarmState(connected([]), { type: "events", origin: "live", items: [envelope(1, event)] });
    const before = state;
    state = reduceSwarmState(state, { type: "events", origin: "live", items: [envelope(1, event)] });
    expect(state).toBe(before);
    expect(state.ui.announcement?.id).toBe(1);
  });

  it("a second announcement gets a new id", () => {
    let state = reduceSwarmState(connected([]), {
      type: "events",
      origin: "live",
      items: [envelope(1, { t: "phase.completed", at: T0, phase: "spec" })],
    });
    state = reduceSwarmState(state, {
      type: "events",
      origin: "live",
      items: [envelope(2, { t: "question.pending", at: T0, questionId: "q", text: "Which?" })],
    });
    expect(state.ui.announcement).toEqual({ id: 2, text: "Inko has a question for you" });
  });

  it("a failure names the worker by handle when it is known, and by id when it is not", () => {
    const known = connected([spawn("w1", "builder")]);
    const withFailure = reduceSwarmState(known, {
      type: "events",
      origin: "live",
      items: [envelope(2, { t: "task.failed", at: T0, id: "w1", taskId: "t", error: "x", retrying: false })],
    });
    expect(withFailure.ui.announcement?.text).toBe("Worker @builder failed");

    const unknown = reduceSwarmState(connected([]), {
      type: "events",
      origin: "live",
      items: [envelope(1, { t: "task.failed", at: T0, id: "w9", taskId: "t", error: "x", retrying: true })],
    });
    expect(unknown.ui.announcement?.text).toBe("Worker w9 failed, retrying");
  });

  it("announcementFor is null for an opaque envelope and for an ordinary event", () => {
    const model = createSwarmModel(PROJECT);
    expect(announcementFor({ seq: 1, projectId: PROJECT, opaque: true, t: "phase.completed" }, model)).toBeNull();
    expect(announcementFor(envelope(1, budget(1)), model)).toBeNull();
  });
});

describe("swarmStore: mood and tick", () => {
  it("a tick inside the same minute with an unchanged mood returns the same state", () => {
    const state = connected([]);
    expect(reduceSwarmState(state, { type: "tick", now: state.ui.now })).toBe(state);
  });

  it("a tick into a new minute updates now", () => {
    const state = connected([]);
    const next = reduceSwarmState(state, { type: "tick", now: state.ui.now + 60_000 });
    expect(next).not.toBe(state);
    expect(next.ui.now).toBe(state.ui.now + 60_000);
  });

  it("a tick changes the mood only once the 2.5 s hold has passed", () => {
    let state = reduceSwarmState(initialSwarmState(NOW), { type: "reset", projectId: PROJECT, now: NOW });
    // A phase completing now makes the Head joyful, but the Head was curious first and has not held that for 2.5 s.
    state = reduceSwarmState(state, {
      type: "events",
      origin: "live",
      items: [envelope(1, { t: "phase.completed", at: NOW, phase: "discovery" })],
    });
    expect(state.ui.mood.mood).toBe("curious");

    // Five seconds later the joy has faded (4 s window) and the hold has passed, so the face becomes calm.
    const ticked = reduceSwarmState(state, { type: "tick", now: NOW + 5_000 });
    expect(ticked.ui.mood.mood).toBe("neutral");
    expect(ticked.ui.mood.since).toBe(NOW + 5_000);
  });

  it("a closeGaps with no gap returns the same state", () => {
    const state = connected([budget(1)]);
    expect(reduceSwarmState(state, { type: "closeGaps" })).toBe(state);
  });
});

describe("swarmStore: subscriptions", () => {
  it("notifies subscribers only when the state really changes", () => {
    const store = createSwarmStore({ now: () => NOW });
    let notified = 0;
    const unsubscribe = store.subscribe(() => {
      notified += 1;
    });
    store.dispatch({ type: "tab", tab: "overview" });
    expect(notified).toBe(0);
    store.dispatch({ type: "tab", tab: "board" });
    expect(notified).toBe(1);
    unsubscribe();
    store.dispatch({ type: "tab", tab: "members" });
    expect(notified).toBe(1);
  });

  it("the store's state reduces the same way the reducer alone does", () => {
    const store = createSwarmStore({ now: () => NOW });
    store.dispatch({ type: "reset", projectId: PROJECT, now: NOW });
    const event = budget(1);
    store.dispatch({ type: "events", origin: "live", items: [envelope(1, event)] });
    expect(store.getState().model).toEqual(reduce(createSwarmModel(PROJECT), envelope(1, event)));
  });
});
