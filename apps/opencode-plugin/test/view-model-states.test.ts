import { describe, expect, it } from "vitest";
import type { BackendState, EfStatus } from "../src/rpc.js";
import {
  backendBanner,
  budgetBanner,
  budgetText,
  formatClock,
  gateBanner,
  headerView,
  layoutBanners,
  modelGate,
  pillView,
  readStatus,
} from "../src/gui/view-model.js";

/**
 * The view-model states the window draws, as plain functions (P0.3, P1.1): restored, starting, ready, failed,
 * retrying, gate, loading and parked. No window is needed: these are the decisions the header, banners and pill make.
 */

const READY: BackendState = { state: "ready", attempt: 1, maxAutoAttempts: 4, reason: null, code: null, nextRetryAt: null, autoRetry: true };

const status = (overrides: Partial<EfStatus> = {}): EfStatus => ({
  connected: true,
  directory: "/work/kitchen",
  projectId: "p-kitchen",
  title: "kitchen-app",
  phase: "building",
  workers: 4,
  needsYou: 2,
  spentMicroUsd: 1_820_000,
  building: true,
  sequence: 12,
  backend: READY,
  models: { known: true, roleModels: 2, connections: 0 },
  budget: { usdSpent: 1.82, usdLimit: null, allowancePct: null, parked: false, parkedReason: null },
  ...overrides,
});

/** A local-time stamp, so the HH:MM assertions do not depend on the machine's time zone. */
const at = (hour: number, minute: number): number => new Date(2026, 11, 7, hour, minute).getTime();

describe("header: restored, starting, ready, reconnecting, retrying, failed", () => {
  it("paints the restored status before harnessd answers, with the cache's local time", () => {
    const view = headerView({ live: undefined, restored: { status: status(), savedAt: at(10, 42) } });
    expect(view.kind).toBe("restored");
    expect(view.text).toBe("EF · kitchen-app · Restored from 10:42 · reconnecting");
  });

  it("keeps the restored text while the daemon is down, and says the backend failed when it did", () => {
    const failed: BackendState = { state: "failed", attempt: 2, maxAutoAttempts: 4, reason: "x", code: "timeout", nextRetryAt: null, autoRetry: false };
    expect(headerView({ live: status({ connected: false, backend: failed }), restored: { status: status(), savedAt: at(9, 5) } }).text).toBe(
      "EF · kitchen-app · Restored from 09:05 · backend failed",
    );
  });

  it("drops the restored text once a live status is connected", () => {
    const view = headerView({ live: status(), restored: { status: status(), savedAt: at(10, 42) } });
    expect(view.kind).toBe("ready");
    expect(view.text).toBe("EF · kitchen-app · Build · 4 workers · $1.82 · Inbox 2");
    expect(view.text).not.toContain("Restored");
  });

  it("shows starting, never a blank, when there is neither a live nor a restored status", () => {
    expect(headerView({ live: undefined, restored: undefined })).toEqual({ kind: "starting", text: "Starting EF Harness…", busy: true });
    const starting = status({ connected: false, backend: { ...READY, state: "starting", attempt: 1 } });
    expect(headerView({ live: starting, restored: undefined }).kind).toBe("starting");
  });

  it("shows retrying with the attempt number, and failed with plain words", () => {
    const retrying: BackendState = { state: "retrying", attempt: 3, maxAutoAttempts: 4, reason: "x", code: "timeout", nextRetryAt: null, autoRetry: true };
    expect(headerView({ live: status({ connected: false, backend: retrying }), restored: undefined })).toEqual({
      kind: "starting",
      text: "Starting EF Harness…",
      busy: true,
    });
    const failed: BackendState = { state: "failed", attempt: 4, maxAutoAttempts: 4, reason: "x", code: "unknown", nextRetryAt: null, autoRetry: false };
    expect(headerView({ live: status({ connected: false, backend: failed }), restored: undefined })).toEqual({
      kind: "failed",
      text: "EF · backend failed to start",
    });
  });

  it("formats the cache stamp as two-digit local HH:MM", () => {
    expect(formatClock(at(9, 5))).toBe("09:05");
    expect(formatClock(at(0, 0))).toBe("00:00");
    expect(formatClock(at(23, 59))).toBe("23:59");
  });
});

describe("banner: failed launch with Retry, and retrying with the attempt count", () => {
  it("explains a failed launch with its reason, the attempt count and the Retry action", () => {
    const failed: BackendState = {
      state: "failed",
      attempt: 4,
      maxAutoAttempts: 4,
      reason: "Node.js was not found at \"node\".",
      code: "missing_node",
      nextRetryAt: null,
      autoRetry: false,
    };
    const banner = backendBanner(failed, at(10, 0));
    expect(banner).toMatchObject({ id: "backend", tone: "danger", action: "retry" });
    expect(banner?.detail).toContain("Node.js was not found");
    expect(banner?.detail).toContain("Install Node.js, then press Retry.");
    expect(banner?.detail).not.toContain("Attempt");
  });

  it("shows the automatic attempt count and the wait until the next try", () => {
    const now = at(10, 0);
    const retrying: BackendState = { state: "retrying", attempt: 2, maxAutoAttempts: 4, reason: "x", code: "timeout", nextRetryAt: now + 4_000, autoRetry: true };
    // While automatic retries run there is no red or amber banner: the window shows the calm line (launchingBanner).
    expect(backendBanner(retrying, now)).toBeUndefined();
  });

  it("is absent while the first attempt is starting and once the backend is ready", () => {
    expect(backendBanner({ ...READY, state: "starting" }, 0)).toBeUndefined();
    expect(backendBanner(READY, 0)).toBeUndefined();
  });
});

describe("model gate: loading, gate and ready", () => {
  it("shows loading, not the gate, until every source has answered", () => {
    expect(modelGate({ status: undefined, hostModels: undefined })).toBe("loading");
    expect(modelGate({ status: status({ models: { known: false, roleModels: 0, connections: 0 } }), hostModels: 0 })).toBe("loading");
    expect(modelGate({ status: status({ models: { known: true, roleModels: 0, connections: 0 } }), hostModels: undefined })).toBe("loading");
  });

  it("shows the gate only when there are no role models, no connections and no host models", () => {
    const none = status({ models: { known: true, roleModels: 0, connections: 0 } });
    expect(modelGate({ status: none, hostModels: 0 })).toBe("gate");
    expect(gateBanner()).toMatchObject({ id: "gate", title: "Connect a model to start", action: "connect" });
  });

  it("is ready as soon as any one usable model exists", () => {
    const none = { known: true, roleModels: 0, connections: 0 };
    expect(modelGate({ status: status({ models: { ...none, connections: 1 } }), hostModels: 0 })).toBe("ready");
    expect(modelGate({ status: status({ models: { ...none, roleModels: 1 } }), hostModels: 0 })).toBe("ready");
    expect(modelGate({ status: status({ models: none }), hostModels: 3 })).toBe("ready");
  });
});

describe("budget: parked, limit and no limit", () => {
  it("shows a park banner with the spend against the limit, and the three choices in the text", () => {
    const parked = { usdSpent: 10, usdLimit: 10, allowancePct: null, parked: true, parkedReason: "project_budget" as const };
    const banner = budgetBanner(parked);
    expect(banner).toMatchObject({ id: "budget", tone: "danger", action: "budget" });
    expect(banner?.detail).toContain("Add budget, switch model, or wait for reset.");
    expect(budgetBanner({ ...parked, parked: false, parkedReason: null })).toBeUndefined();
  });

  it("names the daily cap reset when the park is the daily spend cap", () => {
    const daily = { usdSpent: 2, usdLimit: null, allowancePct: null, parked: true, parkedReason: "daily_spend" as const };
    expect(budgetBanner(daily)?.detail).toContain("resets at midnight UTC");
  });

  it("colours the pill as parked and labels the spend against the limit", () => {
    const parked = status({ budget: { usdSpent: 10, usdLimit: 10, allowancePct: null, parked: true, parkedReason: "project_budget" } });
    const pill = pillView(parked, { discoveryPrimary: "deepseek-v4-pro", worker: "deepseek-v4-flash" });
    expect(pill.tone).toBe("danger");
    expect(pill.label).toBe("Parked: budget · $10.00 of $10.00 · Team: deepseek-v4-pro · Workers: deepseek-v4-flash");
  });

  it("shows the limit in the pill only when there is one, and reads null or zero as no limit", () => {
    const limited = status({ budget: { usdSpent: 1.82, usdLimit: 10, allowancePct: null, parked: false, parkedReason: null } });
    expect(pillView(limited, { worker: "w" }).label).toBe("Team: default · Workers: w · $1.82 of $10.00");
    expect(budgetText({ usdSpent: 1.82, usdLimit: null, allowancePct: null, parked: false, parkedReason: null })).toBe("$1.82");
  });

  it("reads a missing, zero or non-numeric limit as no limit, never as exceeded", () => {
    const readBudget = (usdLimit: unknown) => readStatus({ ...status(), budget: { usdSpent: 3, usdLimit, parked: false } })?.budget;
    expect(readBudget(undefined)?.usdLimit).toBeNull();
    expect(readBudget(0)?.usdLimit).toBeNull();
    expect(readBudget("10")?.usdLimit).toBeNull();
    expect(readBudget(10)?.usdLimit).toBe(10);
    expect(readBudget(undefined)?.parked).toBe(false);
  });

  it("clamps allowance pacing to 0 to 100 and reads missing pacing as null", () => {
    const withPacing = (allowancePct: unknown) => readStatus({ ...status(), budget: { usdSpent: 0, allowancePct } })?.budget.allowancePct;
    expect(withPacing(42)).toBe(42);
    expect(withPacing(140)).toBe(100);
    expect(withPacing(-3)).toBe(0);
    expect(withPacing(undefined)).toBeNull();
  });
});

describe("readStatus defaults for an older or partial answer", () => {
  it("fills the new fields with safe defaults, so an old daemon still paints", () => {
    const parsed = readStatus({ connected: true, directory: "/d", projectId: "p", workers: 1 });
    expect(parsed?.backend).toEqual({ state: "idle", attempt: 0, maxAutoAttempts: 4, reason: null, code: null, nextRetryAt: null, autoRetry: true });
    expect(parsed?.models).toEqual({ known: false, roleModels: 0, connections: 0 });
    expect(parsed?.budget).toEqual({ usdSpent: 0, usdLimit: null, allowancePct: null, parked: false, parkedReason: null });
  });
});

describe("where each banner renders (P0.3.3 placement)", () => {
  const FAILED: BackendState = { state: "failed", attempt: 4, maxAutoAttempts: 4, reason: "port busy", code: "port_busy", nextRetryAt: null, autoRetry: false };
  const RETRYING: BackendState = { state: "retrying", attempt: 2, maxAutoAttempts: 4, reason: "timeout", code: "timeout", nextRetryAt: at(12, 0) + 6_000, autoRetry: true };
  const parked = { usdSpent: 10, usdLimit: 10, allowancePct: null, parked: true, parkedReason: "project_budget" as const };

  it("puts the startup failure at window level, so it shows with no EF session open", () => {
    const layout = layoutBanners({ backends: [READY, FAILED], session: undefined, now: at(12, 0) });
    expect(layout.window.map((item) => item.id)).toEqual(["backend"]);
    expect(layout.window[0]?.action).toBe("retry");
    expect(layout.session).toEqual([]);
  });

  it("shows the retrying state at window level too, and picks the worst folder when several report one", () => {
    expect(layoutBanners({ backends: [READY, RETRYING], session: undefined, now: at(12, 0) }).window[0]?.title).toBe(
      "Starting EF Harness",
    );
    expect(layoutBanners({ backends: [RETRYING, FAILED, READY], session: undefined, now: at(12, 0) }).window[0]?.title).toBe(
      "EF could not start its backend",
    );
  });

  it("shows no window banner when every backend is ready, even with a session open", () => {
    const layout = layoutBanners({ backends: [READY, READY], session: { gate: false, budget: undefined }, now: at(12, 0) });
    expect(layout.window).toEqual([]);
  });

  it("keeps the model gate and the budget park in the session strip, only for the current session", () => {
    const withSession = layoutBanners({ backends: [READY], session: { gate: true, budget: parked }, now: at(12, 0) });
    expect(withSession.window).toEqual([]);
    expect(withSession.session.map((item) => item.id)).toEqual(["gate", "budget"]);

    const withoutSession = layoutBanners({ backends: [READY], session: undefined, now: at(12, 0) });
    expect(withoutSession.session).toEqual([]);
  });

  it("keeps a window failure and the session banners together when both apply", () => {
    const layout = layoutBanners({ backends: [FAILED], session: { gate: false, budget: parked }, now: at(12, 0) });
    expect(layout.window.map((item) => item.id)).toEqual(["backend"]);
    expect(layout.session.map((item) => item.id)).toEqual(["budget"]);
  });
});
