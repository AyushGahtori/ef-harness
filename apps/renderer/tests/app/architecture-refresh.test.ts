import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ARCHITECTURE_REFRESH_DEBOUNCE_MS,
  createArchitectureRefresh,
} from "../../src/app/architecture-refresh.js";
import type { DaemonEvent } from "../../src/shell/types.js";
import { repoRoot } from "@ef-harness/test-kit";

function event(type: string, payload: Record<string, unknown>): DaemonEvent {
  return { seq: 1, streamEpoch: "e", topic: "pipeline", type, payload };
}

const published = (projectId: string) =>
  event("canvas.architecture.published", { projectId, workItemId: "w", revisionId: "rev-1", nodeCount: 3 });

const archComplete = (projectId: string) =>
  event("pipeline.stage", { projectId, workItemId: "w", stage: "architecture", status: "complete" });

describe("architecture refresh after a diagram is published (BUG-020 step 4, BUG-023)", () => {
  let refresh: ReturnType<typeof vi.fn>;
  let shown: string | null;

  beforeEach(() => {
    vi.useFakeTimers();
    refresh = vi.fn();
    shown = "proj-a";
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function make() {
    return createArchitectureRefresh({ shownProjectId: () => shown, refresh });
  }

  it("re-reads the snapshot 500 ms after canvas.architecture.published for the shown project", () => {
    const r = make();
    expect(r.handle(published("proj-a"))).toBe(true);
    vi.advanceTimersByTime(ARCHITECTURE_REFRESH_DEBOUNCE_MS - 1);
    expect(refresh).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("uses a 500 ms debounce", () => {
    expect(ARCHITECTURE_REFRESH_DEBOUNCE_MS).toBe(500);
  });

  it("re-reads when the architecture stage completes for the shown project", () => {
    const r = make();
    expect(r.handle(archComplete("proj-a"))).toBe(true);
    vi.advanceTimersByTime(500);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("ignores the architecture stage while it is still running", () => {
    const r = make();
    expect(r.handle(event("pipeline.stage", { projectId: "proj-a", stage: "architecture", status: "started" }))).toBe(
      false,
    );
    vi.advanceTimersByTime(2_000);
    expect(refresh).not.toHaveBeenCalled();
  });

  it("ignores other projects, even when the event is an architecture event", () => {
    const r = make();
    expect(r.handle(published("proj-b"))).toBe(false);
    expect(r.handle(archComplete("proj-b"))).toBe(false);
    vi.advanceTimersByTime(2_000);
    expect(refresh).not.toHaveBeenCalled();
  });

  it("ignores events when no project is shown yet", () => {
    shown = null;
    const r = make();
    expect(r.handle(published("proj-a"))).toBe(false);
    vi.advanceTimersByTime(2_000);
    expect(refresh).not.toHaveBeenCalled();
  });

  it("coalesces a burst into one refresh that fires 500 ms after the last trigger", () => {
    const r = make();
    r.handle(published("proj-a"));
    vi.advanceTimersByTime(300);
    r.handle(archComplete("proj-a"));
    vi.advanceTimersByTime(300);
    expect(refresh).not.toHaveBeenCalled();
    r.handle(published("proj-a"));
    vi.advanceTimersByTime(499);
    expect(refresh).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("re-reads once when tasks change state, so the colours follow the build", () => {
    const r = make();
    for (const type of ["task.state", "build.task_started", "build.task_verified", "build.task_accepted", "build.task_failed", "build.task_held", "build.task_blocked"]) {
      expect(r.handle(event(type, { taskId: "t1" }))).toBe(true);
    }
    expect(r.handle(event("build.task_started", { projectId: "proj-b", taskId: "t1" }))).toBe(false);
    vi.advanceTimersByTime(500);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("does not re-read for unrelated events", () => {
    const r = make();
    expect(r.handle(event("worker.status", { id: "w1", status: "working" }))).toBe(false);
    expect(r.handle(event("canvas.layout.changed", { projectId: "proj-a" }))).toBe(false);
    vi.advanceTimersByTime(2_000);
    expect(refresh).not.toHaveBeenCalled();
  });

  it("dispose cancels a pending refresh", () => {
    const r = make();
    r.handle(published("proj-a"));
    r.dispose();
    vi.advanceTimersByTime(2_000);
    expect(refresh).not.toHaveBeenCalled();
    expect(r.handle(published("proj-a"))).toBe(false);
  });
});
