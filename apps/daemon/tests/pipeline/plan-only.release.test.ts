// covers: AREA-PLAN — a plan-only project ends with a finished plan and no invitation to build; a change shows as used
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { bindKnowledgeGraph, GlobalBrokerDb } from "@ef-harness/db";
import { afterEach, describe, expect, it } from "vitest";
import { releaseSpecExpansionZ3 } from "@ef-harness/spec-expansion";
import { openCanvasDaemonSession } from "../../src/canvas/session.js";
import { planChangeStates } from "../../src/chat/plan-revision.js";
import { META_PLAN_ONLY } from "../../src/discovery/plan-only.js";
import { createModelGateway } from "../../src/models/model-gateway.js";
import { PipelineOrchestrator } from "../../src/pipeline/pipeline-orchestrator.js";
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

describe("the end of planning", () => {
  it("says a plan-only plan is finished and where it is, and that the change is in it", async () => {
    const profileDir = tempDir("ef-planonly-");
    const workspaceDir = tempDir("ef-planonly-ws-");
    const broker = GlobalBrokerDb.open({ root: profileDir });
    closers.push(() => broker.close());
    const runtimeMgr = new ProjectRuntimeManager({ profileDir, appVersion: "0.1.0-test", broker });
    closers.push(() => runtimeMgr.close());
    const runtime = await runtimeMgr.createProject({ workspaceDir, title: "Plan only app" });
    const readiness = seedSettledDiscoveryDecisions(runtime);
    runtime.stateDb.setMeta(META_PLAN_ONLY, "1");
    bindKnowledgeGraph(runtime.stateDb).commitChangeSet({
      origin: "chat",
      author: "user",
      summary: "change",
      createdAt: 1,
      nodes: [{ op: "create", id: "dec-user-change-a", kind: "decision", title: "Change request", text: "use dark mode", status: "active", fields: { basis: "explicit", source: "plan_change" } }],
      edges: [],
    });
    const sessions: Array<{ close: () => Promise<void> }> = [];
    const orchestrator = new PipelineOrchestrator({
      projectRuntime: runtimeMgr,
      modelGateway: createModelGateway({}),
      allowDeterministicFallback: true,
      canvasSessionFor: (active) => {
        const session = openCanvasDaemonSession({ state: active.stateDb, profileDir });
        sessions.push(session);
        return session;
      },
      disableZ3Wasm: true,
      researchNetwork: "denied",
      architectModel: scriptedArchitectModel(),
    });
    closers.push(async () => {
      for (const session of sessions) await session.close();
    });

    expect((await orchestrator.run({ discoveryReadiness: readiness })).status).toBe("plan_preview");

    const said = runtimeMgr.listTurns().filter((turn) => turn.role === "assistant").at(-1)!.text;
    expect(said).toContain("No code is written");
    expect(said).toContain(".ef-harness/plans");
    expect(said).toContain("“use dark mode”");
    expect(planChangeStates(runtime.stateDb)).toMatchObject([{ text: "use dark mode", state: "used" }]);
    expect(fs.existsSync(path.join(workspaceDir, "package.json"))).toBe(false);
  });
});
