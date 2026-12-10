// covers: AREA-DAEMON-FEAT — canvas layout and dictation session state
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CanvasLayoutRepo, bindKnowledgeGraph, openProjectStateDb } from "@ef-harness/db";
import { dispatchCanvasDaemon, openCanvasDaemonSession } from "../../src/canvas/session.js";
import { tempDir } from "@ef-harness/test-kit";

const closers: Array<() => Promise<void> | void> = [];
const dirs: string[] = [];

afterEach(async () => {
  for (const close of closers.splice(0)) await close();
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

describe("canvas daemon session", () => {
  it("persists layout across restart, toggles dictation, and reads spec outline and impact through canvas IPC", async () => {
    const rootDir = tempDir("ef-canvas-daemon");
    dirs.push(rootDir);
    const profileDir = path.join(rootDir, "profile");
    const projectId = "C64Daemon";
    const state = openProjectStateDb({ projectId, rootDir });
    closers.unshift(() => {
      if (!state.isClosed()) state.close();
    });
    bindKnowledgeGraph(state).commitChangeSet({
      origin: "kernel",
      author: "tester",
      createdAt: 1,
      nodes: [{ op: "create", id: "F1", kind: "feature", title: "Kitchen", text: "", fields: { feature: "F1" } }],
    });
    const session = openCanvasDaemonSession({ state, profileDir, pressure: () => "RED" });
    closers.unshift(() => session.close());
    expect(
      dispatchCanvasDaemon(session, "canvas.layout.upsert", {
        nodeId: "F1",
        viewLevel: 2,
        x: 220,
        y: 120,
        pinnedByUser: true,
      }).handled,
    ).toBe(true);
    expect(
      dispatchCanvasDaemon(session, "composer.focus.begin", {
        draftId: "single-composer",
        inputStartedAt: "2026-01-01T00:00:00.000Z",
        activeTab: "canvas",
        selectedCanvasNodeIds: ["F1"],
        openQuestionCardId: null,
        openQuestionOptionsVersion: null,
        focusedFeatureId: "F1",
        inspectedTaskId: null,
        previewSelectedElement: null,
      }),
    ).toMatchObject({ handled: true, result: { draftId: "single-composer", selectedCanvasNodeIds: ["F1"] } });
    expect(
      dispatchCanvasDaemon(session, "canvas.tabs.insertNodes", {
        nodes: [
          { id: "F-Orders", kind: "feature", title: "Orders", fields: { feature: "F-Orders", slug: "orders" } },
          {
            id: "R17",
            kind: "decision",
            title: "Cutoff",
            text: "Orders stop at cutoff",
            fields: { feature: "F-Orders", basis: "explicit" },
          },
          { id: "T-05", kind: "task", title: "Order form", fields: { feature: "F-Orders" } },
        ],
      }),
    ).toMatchObject({ handled: true, result: { inserted: 3 } });
    expect(
      dispatchCanvasDaemon(session, "canvas.tabs.linkEdge", { src: "T-05", type: "depends_on", dst: "R17" }),
    ).toMatchObject({ handled: true, result: { linked: true } });
    const outline = dispatchCanvasDaemon(session, "canvas.tabs.readOutline", {});
    expect(outline.handled).toBe(true);
    if (!outline.handled) return;
    const body = outline.result as { decisions: { id: string }[]; features: { id: string }[] };
    expect(body.decisions.map((item) => item.id)).toContain("R17");
    expect(body.features.map((item) => item.id)).toContain("F-Orders");
    expect(dispatchCanvasDaemon(session, "canvas.intent.impact", { startId: "R17" })).toMatchObject({
      handled: true,
      result: {
        nodes: expect.arrayContaining([
          { id: "R17", depth: 0 },
          { id: "T-05", depth: 1 },
        ]),
      },
    });
    expect(dispatchCanvasDaemon(session, "canvas.intent.vocabulary", { heard: "11:15", intended: "11:50" })).toMatchObject({
      handled: true,
      result: { promoted: false, occurrenceCount: 1 },
    });
    expect(
      dispatchCanvasDaemon(session, "canvas.intent.autoStart", {
        deltaTasks: 9,
        deltaCostMicroUsd: 0,
        needsOwner: true,
      }),
    ).toMatchObject({ handled: true, result: { needsOwner: true } });
    const recording = await session.setRecording(true);
    expect(recording.recording).toBe(true);
    expect(recording.mode === "os" || recording.mode === "whisper").toBe(true);
    expect((await session.setRecording(false)).recording).toBe(false);
    state.close();

    const reopened = openProjectStateDb({ projectId, rootDir });
    closers.unshift(() => {
      if (!reopened.isClosed()) reopened.close();
    });
    expect(new CanvasLayoutRepo(reopened.writer).loadAll(2)).toEqual([
      { nodeId: "F1", viewLevel: 2, x: 220, y: 120, pinnedByUser: true },
    ]);
  });
});