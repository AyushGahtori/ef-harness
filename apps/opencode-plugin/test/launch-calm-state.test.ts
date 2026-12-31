import { describe, expect, it } from "vitest";
import type { BackendState, EfStatus } from "../src/rpc.js";
import { backendBanner, headerView, layoutBanners, STARTING_TEXT } from "../src/gui/view-model.js";

/** While the backend starts, the window shows one calm state: no attempt counter, no red banner, no "Trying" wording. */

const backend = (patch: Partial<BackendState>): BackendState => ({
  state: "idle",
  attempt: 0,
  maxAutoAttempts: 4,
  reason: null,
  code: null,
  nextRetryAt: null,
  autoRetry: true,
  ...patch,
});

const READY = backend({ state: "ready", attempt: 1 });
const STARTING = backend({ state: "starting", attempt: 1 });
const RETRYING = backend({ state: "retrying", attempt: 2, reason: "The backend did not answer within 30 s.", code: "timeout", nextRetryAt: 999_999 });
const FAILED = backend({
  state: "failed",
  attempt: 4,
  reason: "Node.js was not found at \"node\". Install Node.js 24 or set EF_HARNESS_NODE.",
  code: "missing_node",
  autoRetry: false,
});

const live = (state: BackendState, connected = false): EfStatus =>
  ({ connected, backend: state, projectId: null, title: null }) as unknown as EfStatus;

const COUNTER = /attempt|trying|\bof \d|\d+ s\b|\bnext try\b/i;

describe("header: one calm state while the backend starts", () => {
  it("before the first answer, the header says it is starting, with the spinner flag", () => {
    expect(headerView({ live: undefined, restored: undefined })).toEqual({ kind: "starting", text: STARTING_TEXT, busy: true });
    expect(STARTING_TEXT).toBe("Starting EF Harness…");
  });

  it("starting, idle and retrying all read the same calm text, with no attempt number", () => {
    for (const state of [STARTING, backend({ state: "idle" }), RETRYING, backend({ state: "retrying", attempt: 3 })]) {
      const view = headerView({ live: live(state), restored: undefined });
      expect(view).toEqual({ kind: "starting", text: "Starting EF Harness…", busy: true });
      expect(view.text).not.toMatch(COUNTER);
    }
  });

  it("failed is the only state that reads as a failure", () => {
    expect(headerView({ live: live(FAILED), restored: undefined })).toEqual({ kind: "failed", text: "EF · backend failed to start" });
  });

  it("a connected backend is ready, with no spinner", () => {
    expect(headerView({ live: live(READY, true), restored: undefined }).kind).toBe("ready");
    expect(headerView({ live: live(READY, true), restored: undefined }).busy).toBeUndefined();
  });
});

describe("banner: the red banner only after a real failure", () => {
  it("no red banner while starting or retrying, however many attempts have run", () => {
    expect(backendBanner(STARTING)).toBeUndefined();
    expect(backendBanner(RETRYING)).toBeUndefined();
    expect(backendBanner(backend({ state: "retrying", attempt: 4 }))).toBeUndefined();
  });

  it("a failure is red, names the reason, offers Retry, and has no attempt counter", () => {
    const banner = backendBanner(FAILED);
    expect(banner).toMatchObject({ id: "backend", tone: "danger", action: "retry", title: "EF could not start its backend" });
    expect(banner?.detail).toContain("Node.js was not found");
    expect(banner?.detail).toContain("Install Node.js 24");
    expect(banner?.detail).not.toMatch(/Attempt/);
  });

  it("a timeout failure keeps its reason and its hint", () => {
    const banner = backendBanner(backend({ state: "failed", attempt: 4, reason: "The backend did not answer within 30 s.", code: "timeout" }));
    expect(banner?.detail).toBe("The backend did not answer within 30 s. Press Retry. If it fails again, read the backend log.");
  });
});

describe("layout: a launch in progress has no window line, then at most one red banner", () => {
  const now = 0;

  it("a launch in progress shows no window line at any step: the status pill says it", () => {
    for (const state of [STARTING, RETRYING, backend({ state: "retrying", attempt: 3, nextRetryAt: 9 }), backend({ state: "retrying", attempt: 4 })]) {
      expect(layoutBanners({ backends: [state], session: undefined, now }).window).toEqual([]);
    }
  });

  it("exhausted attempts show the red banner with Retry", () => {
    const [item] = layoutBanners({ backends: [FAILED], session: undefined, now }).window;
    expect(item).toMatchObject({ tone: "danger", action: "retry" });
  });

  it("a failed folder wins over a starting one", () => {
    expect(layoutBanners({ backends: [READY, STARTING], session: undefined, now }).window).toEqual([]);
    expect(layoutBanners({ backends: [STARTING, FAILED], session: undefined, now }).window[0]?.tone).toBe("danger");
  });

  it("a ready backend shows no window line at all", () => {
    expect(layoutBanners({ backends: [READY], session: undefined, now }).window).toEqual([]);
  });
});
