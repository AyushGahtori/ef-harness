// covers: AREA-PLAN — the pipeline tells the owner what it is doing (pipeline.activity), and the architecture publish and completion carry counts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { GlobalBrokerDb } from "@ef-harness/db";
import { afterEach, describe, expect, it } from "vitest";
import { releaseSpecExpansionZ3 } from "@ef-harness/spec-expansion";
import { openCanvasDaemonSession } from "../../src/canvas/session.js";
import { createModelGateway } from "../../src/models/model-gateway.js";
import { PipelineOrchestrator, type PipelineBusEvent } from "../../src/pipeline/pipeline-orchestrator.js";
import { ProjectRuntimeManager } from "../../src/project/project-runtime.js";
import { scriptedArchitectModel, seedSettledDiscoveryDecisions } from "./offline-pipeline-fixture.js";

const dirs: string[] = [];
const closers: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  await releaseSpecExpansionZ3();
  for (const close of closers.splice(0).reverse()) await close();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
});

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

describe("pipeline activity lines and architecture counts", () => {
  it("tags every activity line with the project and work item, and sends the architecture counts and publish event", async () => {
    const profileDir = tempDir("ef-activity-pipe-");
    const workspaceDir = tempDir("ef-activity-pipe-ws-");
    const broker = GlobalBrokerDb.open({ root: profileDir });
    closers.push(() => broker.close());
    const runtimeMgr = new ProjectRuntimeManager({ profileDir, appVersion: "0.1.0-test", broker });
    closers.push(() => runtimeMgr.close());
    const runtime = await runtimeMgr.createProject({ workspaceDir, title: "Activity app" });
    const readiness = seedSettledDiscoveryDecisions(runtime);

    const bus: PipelineBusEvent[] = [];
    const sessions: Array<{ close: () => Promise<void> }> = [];
    let now = 1_000;
    const orchestrator = new PipelineOrchestrator({
      projectRuntime: runtimeMgr,
      modelGateway: createModelGateway({}),
      // Offline run: no provider key, so feature planning takes the deterministic path this test asserts on.
      allowDeterministicFallback: true,
      canvasSessionFor: (active) => {
        const session = openCanvasDaemonSession({ state: active.stateDb, profileDir });
        sessions.push(session);
        return session;
      },
      disableZ3Wasm: true,
      researchNetwork: "denied",
      architectModel: scriptedArchitectModel(),
      now: () => now,
      onEvents: (events) => {
        bus.push(...events);
      },
    });
    closers.push(async () => {
      for (const session of sessions) await session.close();
    });

    orchestrator.noteDiscoveryRunning(runtime);
    now = 5_000;
    const outcome = await orchestrator.run({ discoveryReadiness: readiness });
    expect(outcome.status).toBe("plan_preview");

    // Every activity line names its project and work item, or the plugin's project filter drops it.
    const activity = bus.filter((event) => event.type === "pipeline.activity");
    expect(activity.length).toBeGreaterThan(0);
    for (const event of activity) {
      expect(event.payload.projectId).toBe(runtime.projectId);
      expect(event.payload.workItemId).toBe(runtime.workItemId);
      const text = String(event.payload.text);
      expect(text.length).toBeGreaterThan(0);
      expect(text.length).toBeLessThanOrEqual(160);
      expect(text).not.toMatch(/contract:|entity:|\bD-|LEAFGROUP/);
    }
    const texts = activity.map((event) => String(event.payload.text));

    // Spec, research, architecture and planning each say what they are doing.
    expect(texts).toContain("Expanding the product spec");
    expect(texts).toContain("Finished expanding the product spec");
    expect(texts).toContain("Researching the topics in the spec");
    expect(texts.some((text) => /^Finished research with \d+ sources$/.test(text))).toBe(true);
    expect(texts).toContain("Designing the system components");
    expect(texts.some((text) => /^Drew the .+ diagram$/.test(text))).toBe(true);
    expect(texts.some((text) => /^Writing the .+ section$/.test(text))).toBe(false); // offline: no narrative model
    expect(texts.some((text) => /^Planning feature 1 of 1: /.test(text))).toBe(true);
    expect(texts.some((text) => /^Planned feature 1 of 1: /.test(text))).toBe(true);
    expect(texts).toContain("Checking the plan: every requirement has a task");
    expect(texts).toContain("The plan checks passed");
    // Top-level plan files each get a line; the diagram folder gets one summary line, not one per file.
    expect(texts).toContain("Wrote ARCHITECTURE.md");
    expect(texts).toContain("Wrote master-plan.md");
    expect(texts.some((text) => /^Wrote \d+ files in diagrams\/$/.test(text))).toBe(true);
    expect(texts.some((text) => /\.mmd$/.test(text))).toBe(false);
    const fileLines = activity.filter((event) => event.payload.kind === "file");
    expect(fileLines.length).toBeLessThan(20);
    for (const event of fileLines) {
      if (event.payload.path === undefined) continue;
      expect(String(event.payload.path)).not.toContain("\\");
    }

    // The architecture's completion carries the counts, and the publish event carries the same numbers.
    const archComplete = bus.find(
      (event) => event.type === "pipeline.stage" && event.payload.stage === "architecture" && event.payload.status === "complete",
    );
    expect(archComplete).toBeDefined();
    const revisionId = archComplete?.payload.revisionId;
    const nodeCount = archComplete?.payload.nodeCount;
    const edgeCount = archComplete?.payload.edgeCount;
    expect(typeof revisionId).toBe("string");
    expect(typeof nodeCount).toBe("number");
    expect(typeof edgeCount).toBe("number");
    expect(texts).toContain(`Saved the architecture: ${String(nodeCount)} components, ${String(edgeCount)} links`);

    const published = bus.find((event) => event.type === "canvas.architecture.published");
    expect(published?.payload).toEqual({
      projectId: runtime.projectId,
      workItemId: runtime.workItemId,
      revisionId,
      nodeCount,
      edgeCount,
    });
    // The publish event comes before the stage completes, so the canvas can open on data that is already there.
    expect(bus.indexOf(published!)).toBeLessThan(bus.indexOf(archComplete!));
  }, 120_000);
});
