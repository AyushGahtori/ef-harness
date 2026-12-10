// covers: AREA-STEER — steering durable wire: writes canonical user_pause holds and keeps router@1 targets
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TelemetryDb } from "@ef-harness/db";
import { SpecialistStateDb } from "@ef-harness/planner";
import { landedAskOwner } from "../../src/dispatcher/ask-owner-port.js";
import { createFourRouteSteeringDispatcher } from "../../src/dispatcher/index.js";
import { USER_PAUSED_REASON } from "../../src/dispatcher/types.js";
import { DispatcherClausePort } from "../../src/router/dispatcher-port.js";
import { openSteeringRouter, type RouterModelPort, type RouterPrompt } from "../../src/router/index.js";
import * as stateFile from "../../src/router/state-file.js";

/**
 * Teardown is LIFO: the SQLite handles opened after the temp dir are closed before the dir is
 * removed, otherwise Windows refuses to delete the still-open state.db/telemetry.db (EPERM).
 */
const cleanups: Array<() => void> = [];
const tempDirs: string[] = [];

/**
 * The assembly opens state.db (openSteeringState) and telemetry.db (TelemetryDb.open) itself and
 * exposes no close(), so capture those two handles while it is being built and close them first.
 */
function createAssemblyCapturingDbHandles(
  seed: Parameters<typeof createFourRouteSteeringDispatcher>[0],
): ReturnType<typeof createFourRouteSteeringDispatcher> {
  const openState = stateFile.openSteeringState;
  const openTelemetry = TelemetryDb.open;
  const stateSpy = vi.spyOn(stateFile, "openSteeringState").mockImplementation((location: string) => {
    const db = openState(location);
    cleanups.push(() => db.close());
    return db;
  });
  const telemetrySpy = vi.spyOn(TelemetryDb, "open").mockImplementation((options) => {
    const db = openTelemetry.call(TelemetryDb, options);
    cleanups.push(() => db.close());
    return db;
  });
  try {
    return createFourRouteSteeringDispatcher(seed);
  } finally {
    telemetrySpy.mockRestore();
    stateSpy.mockRestore();
  }
}

afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  for (const dir of tempDirs.splice(0).reverse()) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});

describe("steering durable wire", () => {
  it("writes canonical user_pause holds and keeps router@1 targets", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ef-steering-"));
    tempDirs.push(dir);
    const stateDbPath = join(dir, "state.db");
    const telemetryDbPath = join(dir, "telemetry.db");
    const askDb = SpecialistStateDb.memory();
    cleanups.push(() => askDb.close());
    const assembly = createAssemblyCapturingDbHandles({
      stateDbPath,
      telemetryDbPath,
      askOwner: landedAskOwner(askDb),
      workers: [
        { id: "W-1", featureId: "F-Orders", taskId: "T-Orders", checkpointRef: "ckpt" },
      ],
      tasks: [{ taskId: "T-Orders", featureId: "F-Orders", title: "Orders" }],
      features: [{ featureId: "F-Orders", title: "Orders" }],
    });
    const paused = assembly.stopController.pauseFeature("F-Orders", "m1");
    expect(paused.holdsAdded).toEqual(["T-Orders"]);
    const db = new DatabaseSync(stateDbPath);
    const hold = db.prepare("SELECT reason FROM task_holds WHERE task = 'T-Orders'").get() as
      | { reason?: string }
      | undefined;
    expect(hold?.reason).toBe(USER_PAUSED_REASON);
    expect(USER_PAUSED_REASON).toBe("user_pause");
    const control = db.prepare("SELECT value FROM meta WHERE key = 'steering.control_state'").get() as
      | { value?: string }
      | undefined;
    expect(control?.value).toBe("RUNNING");
    db.close();

    const answer = await assembly.dispatcher.dispatchReadOnlyQuery({
      msgSeq: "q1",
      text: "Where is the missing kitchen fact?",
    });
    expect(answer.route).toBe(1);
    expect(answer.receipt.detail.answer?.length).toBeGreaterThan(0);

    const routerDb = join(dir, "router.db");
    const model: RouterModelPort = {
      usesProvider: true,
      complete(prompt: RouterPrompt): unknown {
        const target = prompt.allowedTargetIds.includes("F-Kitchen") ? "F-Kitchen" : prompt.allowedTargetIds[0];
        return {
          clauses: [
            {
              span: { start: 0, end: prompt.messageText.length },
              intent: "change",
              target_id: target,
              confidence: 0.91,
              needs_clarification: false,
            },
          ],
        };
      },
    };
    const router = openSteeringRouter({
      stateDbPath: routerDb,
      model,
      dispatch: new DispatcherClausePort(assembly.dispatcher),
    });
    cleanups.push(() => router.close());
    router.catalog?.upsert({
      id: "F-Kitchen",
      kind: "feature",
      title: "Kitchen",
      text: "cutoff for the kitchen list",
      status: "active",
    });
    const receipt = await router.submit({
      messageId: "steer-1",
      origin: "chat_composer",
      text: "Change the cutoff to 10:30",
    });
    expect(receipt.status).toBe("DONE");
    expect(receipt.clauses[0]?.targetCandidateIds).toEqual(["F-Kitchen"]);
  });
});
