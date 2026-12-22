// covers: EF Center plan Phase 6 — replaying a recorded run shows what a fresh snapshot shows, after every stage
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { asEvents, snapshotFromDaemonResult } from "../../src/app/live-port.js";
import { boardModel } from "../../src/dashboard/board-cards.js";
import { createConnectedShell } from "../../src/shell/shell.js";
import type { DaemonView } from "../../src/shell/types.js";

interface Recording {
  readonly steps: ReadonlyArray<{ readonly name: string; readonly eventCount: number; readonly snapshot: unknown }>;
  readonly events: ReadonlyArray<{ readonly type: string; readonly payload?: unknown }>;
}

const run = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, "../fixtures/ef-center-run.json"), "utf8")) as Recording;

function shellFrom(raw: unknown) {
  const snapshot = snapshotFromDaemonResult(raw);
  if (!snapshot) throw new Error("the recording holds a snapshot the page cannot read");
  const connected = createConnectedShell({ snapshot });
  const deliver = (events: readonly unknown[]) => {
    connected.client.deliver({
      jsonrpc: "2.0",
      method: "events.batch",
      params: { stream_epoch: snapshot.streamEpoch, events: asEvents(events, snapshot.streamEpoch) },
    });
    connected.clock.flush(15);
  };
  return { deliver, view: (): DaemonView => connected.shell.daemon.store.view() };
}

/** The parts of the screen that say what is true about the project right now. */
function facts(view: DaemonView) {
  return {
    project: view.projectInfo,
    work: view.work,
    needs: view.needs,
    // Chat lines feed only the old side rail; the conversation itself is OpenCode's.
    inbox: view.inbox.filter((item) => item.bucket !== "chat"),
    workers: view.workers.map((worker) => ({ ...worker, updatedSeq: 0 })),
    governor: view.governor,
    plan: view.plan,
    cards: boardModel(view).cards,
  };
}

describe("a recorded run, replayed", () => {
  it("records a plan and a build", () => {
    expect(run.steps.map((step) => step.name)).toEqual(["created", "planned", "built"]);
    expect(run.events.length).toBeGreaterThan(200);
  });

  it("shows after each stage what a fresh snapshot shows", { timeout: 30_000 }, () => {
    const live = shellFrom(run.steps[0]!.snapshot);
    let delivered = run.steps[0]!.eventCount;
    for (const step of run.steps.slice(1)) {
      // One at a time, as they arrived.
      for (; delivered < step.eventCount; delivered += 1) live.deliver([run.events[delivered]]);
      const fresh = facts(shellFrom(step.snapshot).view());
      const shown = facts(live.view());
      for (const key of Object.keys(fresh) as Array<keyof typeof fresh>) {
        expect(shown[key], `${step.name}: ${key}`).toEqual(fresh[key]);
      }
    }
  });

  it("does not call a build with waiting work finished", () => {
    const built = shellFrom(run.steps[2]!.snapshot).view();
    const last = run.events.findLast((event) => event.type === "build.completed")!.payload as { status: string; heldTaskIds: string[] };
    expect(last.heldTaskIds.length).toBeGreaterThan(0);
    expect(last.status).toBe("paused");
    expect(built.work?.lastBuild).toBe("paused");
    expect(built.projectInfo?.phase).not.toBe("complete");
  });
});
