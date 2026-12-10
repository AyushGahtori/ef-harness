// covers: AREA-PLAN — does no downstream work for a cosmetic edit
import { describe, expect, it } from "vitest";

import { MICRO_USD_PER_DELTA_TASK, RevisionImpactPreviewer } from "../../src/revisions/index.js";
import { edit, engineFor, holdTasks, insertEdge, insertNode, insertTask, openDb, taskRow } from "./fixture.js";

describe("impact preview timing (release)", () => {
  it("formats the zero-token impact preview for a breaking order-form edit", () => {
    const db = openDb();
    insertNode(db, {
      id: "C-Api",
      kind: "contract",
      title: "Order API",
      text: "Order API",
      fields: {
        schema: {
          id: { type: "string", required: true },
          email: { type: "string", required: true },
        },
      },
    });
    insertNode(db, { id: "T-Active", kind: "task", title: "Order form", text: "form" });
    insertTask(db, { id: "T-Active", state: "WORKING", title: "Order form" });
    insertEdge(db, { src: "T-Active", type: "implements", dst: "C-Api" });
    for (const id of ["T-Fin1", "T-Fin2"]) {
      insertNode(db, { id, kind: "task", title: id, text: id, fields: { satisfiedChecks: ["CHK-Api"] } });
      insertTask(db, { id, state: "DONE", title: id });
      insertEdge(db, { src: id, type: "implements", dst: "C-Api" });
    }
    insertNode(db, { id: "CHK-Api", kind: "check", title: "Id", text: "id remains" });
    insertEdge(db, { src: "CHK-Api", type: "verifies", dst: "C-Api" });
    for (let index = 1; index <= 9; index += 1) {
      const id = `T-U${index}`;
      insertNode(db, { id, kind: "task", title: id, text: id });
      insertTask(db, { id, state: index === 1 ? "WORKING" : "DONE", title: id });
    }
    const previewer = new RevisionImpactPreviewer();
    const started = performance.now();
    const sample = previewer.format({
      contractCount: 1,
      activeTasks: [{ id: "T-Active", title: "Order form" }],
      finishedTaskCount: 2,
      untouchedTaskCount: 9,
      deltaTasks: 2,
      deltaCostMicroUsd: 2 * MICRO_USD_PER_DELTA_TASK,
    });
    expect(performance.now() - started).toBeLessThan(15);
    expect(previewer.llmCalls).toBe(0);
    expect(sample).toBe(
      "Touches 1 contract, pauses 1 active task ('Order form'), re-checks 2 finished tasks, leaves 9 other tasks untouched · Est. delta: +2 tasks, ~$0.35",
    );
    const batch = engineFor(db).commitBatch({
      edits: [
        edit({
          nodeId: "C-Api",
          nodeKind: "contract",
          beforeText: "Order API",
          afterText: "Order API",
          beforeFields: {
            schema: {
              id: { type: "string", required: true },
              email: { type: "string", required: true },
            },
          },
          afterFields: { schema: { id: { type: "string", required: true } } },
        }),
      ],
      triggerSource: "canvas",
      flushReason: "apply",
    });
    expect(batch.preview).toBe(sample);
    expect(batch.llmCalls).toBe(0);
    expect(batch.holdTaskIds).toEqual(["T-Active"]);
    expect(holdTasks(db)).toEqual(["T-Active"]);
    expect(taskRow(db, "T-U1")).toEqual({ state: "WORKING", verified: 0 });
    db.close();
  });
});
