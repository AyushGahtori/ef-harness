// covers: AREA-PLAN — the product brief comes only from the triggering chat thread, and that thread is kept for Retry
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openHarnessDatabases } from "../../src/bootstrap/databases.js";
import { globalDatabasePath, stateDatabasePath } from "../../src/bootstrap/paths.js";
import { openCanvasDaemonSession } from "../../src/canvas/session.js";
import { createModelGateway } from "../../src/models/model-gateway.js";
import { META_PIPELINE_THREAD } from "../../src/pipeline/pipeline-plan-snapshot.js";
import { PipelineOrchestrator, type PipelineRunOutcome } from "../../src/pipeline/pipeline-orchestrator.js";
import { existingFeaturesNote } from "../../src/pipeline/pipeline-planning-inputs.js";
import { pipelineUserBrief, type BriefTurnSource } from "../../src/pipeline/pipeline-orchestrator-execute.js";
import { ProjectRuntimeManager } from "../../src/project/project-runtime.js";

interface StoredTurn {
  readonly threadId: string;
  readonly author: "developer" | "harness";
  readonly text: string;
}

const turns: StoredTurn[] = [
  { threadId: "thread-A", author: "developer", text: "Riders want lessons from stables near them." },
  { threadId: "thread-A", author: "harness", text: "Who are the riders?" },
  { threadId: "thread-B", author: "developer", text: "A note from a different chat about invoices." },
];

/** A turn source over the stored turns: project turns are every developer turn, thread turns only that thread's. */
const source: BriefTurnSource = {
  projectUserTurns: () => turns.filter((turn) => turn.author === "developer").map((turn) => ({ text: turn.text })),
  threadTurns: (threadId) =>
    turns.filter((turn) => turn.threadId === threadId).map((turn) => ({ author: turn.author, text: turn.text })),
};

describe("the product brief for a run", () => {
  it("uses only the triggering thread's developer turns", () => {
    expect(pipelineUserBrief(source, "thread-A")).toBe("Riders want lessons from stables near them.");
    expect(pipelineUserBrief(source, "thread-B")).toBe("A note from a different chat about invoices.");
  });

  it("says each message once and marks the newest change", () => {
    const change = "Customers do not need an account.";
    const said = ["An app for my bakery.", change, `${change} Show prices in euros.`, `${change} Show prices in euros.`];
    const repeated: BriefTurnSource = { projectUserTurns: () => said.map((text) => ({ text })), threadTurns: () => [] };
    expect(pipelineUserBrief(repeated, null, `${change} Show prices in euros.`)).toBe(
      `An app for my bakery.\n${change}\nNewest change (wins over what was said before): ${change} Show prices in euros.`,
    );
    expect(existingFeaturesNote(["F-Privacy"], true)).toContain("A feature that serves no capability is dropped");
    expect(existingFeaturesNote(["F-Privacy"], false)).toContain("Keep the id and title");
  });

  it("keeps the older all-user-turns behaviour when no thread is known", () => {
    expect(pipelineUserBrief(source, null)).toBe(
      "Riders want lessons from stables near them.\nA note from a different chat about invoices.",
    );
  });
});

const cleanup: Array<() => void> = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const close of cleanup.splice(0).reverse()) close();
});

describe("the thread that triggered a run is kept for Retry", () => {
  it("stores the triggering thread on the project when the run is scheduled", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-user-brief-"));
    const profileDir = path.join(root, "profile");
    const workspace = path.join(root, "workspace");
    fs.mkdirSync(workspace, { recursive: true });
    const opened = openHarnessDatabases(globalDatabasePath(profileDir), stateDatabasePath(profileDir), "0.1.0-test");
    cleanup.push(() => {
      opened.broker.close();
      opened.project.close();
      opened.telemetry.close();
      try {
        fs.rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
      } catch {
        // Windows may keep profile files open briefly after the databases close; a leftover temp folder is not a failure.
      }
    });
    const runtimeMgr = new ProjectRuntimeManager({ profileDir, appVersion: "0.1.0-test", broker: opened.broker });
    cleanup.push(() => runtimeMgr.close());
    await runtimeMgr.createProject({ workspaceDir: workspace, title: "Brief fixture" });
    const orchestrator = new PipelineOrchestrator({
      projectRuntime: runtimeMgr,
      modelGateway: createModelGateway({ broker: opened.broker, telemetry: opened.telemetry }),
      canvasSessionFor: (runtime) => openCanvasDaemonSession({ state: runtime.stateDb, profileDir }),
    });
    // The scheduled run itself is not under test here; only the stored thread is.
    vi.spyOn(orchestrator, "runIfReady").mockResolvedValue(null as PipelineRunOutcome | null);

    orchestrator.triggerAutoIfReady({ canStart: { ready: true } } as never, "thread-B");

    const active = runtimeMgr.activeProject();
    expect(active?.stateDb.getMeta(META_PIPELINE_THREAD)).toBe("thread-B");
  });
});
