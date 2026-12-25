import { afterEach, describe, expect, it, vi } from "vitest";
import { headerView, layoutBanners, stoppedBanner, BUSY_TEXT } from "../src/gui/view-model.js";
import { createRpcHandlers } from "../src/server/rpc-handlers.js";
import type { EfStatus, StoppedRun } from "../src/rpc.js";

// B8.3 and B8.4: a saved-plan read that is cheap and bounded, a busy header instead of "Starting", and the shown-plan banner.

const never = <T>(): Promise<T> => new Promise<T>(() => undefined);

/** The status on a fake clock: the same waits, measured in the same time, none of it slept. */
async function timedStatus<T>(status: () => Promise<T>): Promise<{ value: T; elapsed: number }> {
  vi.useFakeTimers();
  const started = Date.now();
  const pending = status().then((value) => ({ value, elapsed: Date.now() - started }));
  await vi.advanceTimersByTimeAsync(60_000);
  return pending;
}

afterEach(() => {
  vi.useRealTimers();
});

const STOPPED_SAVED: StoppedRun = { stage: "plan_preview", error: null } as unknown as StoppedRun;

describe("header and banners while the backend is busy (B8.4)", () => {
  it("says the backend is busy when the status reads time out with the pipe up", () => {
    const live = { connected: false, busy: true } as unknown as EfStatus;
    const view = headerView({ live, restored: undefined });
    expect(view.kind).toBe("busy");
    expect(view.text).toBe(BUSY_TEXT);
    expect(view.text).not.toMatch(/starting|reconnecting/i);
  });

  it("keeps the starting line when nothing has answered and no busy flag is set", () => {
    const view = headerView({ live: undefined, restored: undefined });
    expect(view.kind).toBe("starting");
  });

  it("a saved plan whose form is in this chat says so, and its button points there", () => {
    const banner = stoppedBanner(STOPPED_SAVED, true);
    expect(banner.title).toBe("Plan shown in chat ↑");
    expect(banner.action).toBe("focus_plan");
  });

  it("before the form is shown the banner still offers Resume", () => {
    const banner = stoppedBanner(STOPPED_SAVED, false);
    expect(banner.title).toBe("Your plan is saved");
    expect(banner.action).toBe("show_plan");
  });

  it("the session banner follows the planShown flag of the current session", () => {
    const layout = layoutBanners({
      backends: [],
      session: { gate: false, budget: undefined, stopped: STOPPED_SAVED, planShown: true },
      now: 0,
    });
    expect(layout.session[0]?.action).toBe("focus_plan");
  });
});

describe("saved-plan read uses plan.get, bounded (B8.3)", () => {
  function ports(calls: string[], planGet: () => Promise<unknown>, summary: () => Promise<unknown> = async () => ({})) {
    return {
      client: {
        connected: true,
        sequence: 1,
        call: async (method: string) => {
          calls.push(method);
          if (method === "plan.get") return planGet();
          if (method === "projects.summary") return summary();
          return {};
        },
        on: () => undefined,
        off: () => undefined,
      },
      projects: {
        projectId: "p1",
        project: null,
        lookup: async () => undefined,
        hasSession: () => false,
        noteSession: () => undefined,
      },
      directory: "/repo",
      log: () => undefined,
      backend: () => ({ state: "ready", attempt: 1, maxAutoAttempts: 8, reason: null, code: null, nextRetryAt: null, autoRetry: true }),
      retryBackend: async () => ({ state: "ready" }),
      discovery: { controls: async () => null },
      chatTarget: undefined,
      ensureProject: async () => undefined,
      onSessionOpen: async () => undefined,
      onChanged: () => undefined,
      planningStopped: () => false,
      emitOpenPanel: async () => undefined,
      showPlan: async () => undefined,
    };
  }

  it("reads plan.get and never snapshot.get for the saved-plan check", async () => {
    const calls: string[] = [];
    const handlers = createRpcHandlers(ports(calls, async () => ({ plan: { status: "plan_preview" } })) as never);
    await timedStatus(() => handlers.status());
    expect(calls).toContain("plan.get");
    expect(calls).not.toContain("snapshot.get");
  });

  it("a plan.get that never answers (a build is running) is not busy: the header stays ready", async () => {
    const calls: string[] = [];
    const handlers = createRpcHandlers(ports(calls, () => never<unknown>()) as never);
    const { value, elapsed } = await timedStatus(() => handlers.status());
    expect(elapsed).toBeLessThan(10_000);
    expect(value.connected).toBe(true);
    expect(value.busy).toBeFalsy();
  });

  it("a daemon read that never answers while the pipe is up reports busy", async () => {
    const calls: string[] = [];
    const handlers = createRpcHandlers(ports(calls, async () => ({}), () => never<unknown>()) as never);
    const { value } = await timedStatus(() => handlers.status());
    expect(value.connected).toBe(true);
    expect(value.busy).toBe(true);
  });
});
