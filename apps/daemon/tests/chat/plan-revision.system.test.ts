// covers: AREA-CHAT — B7: before a build exists, a requested change revises the plan; a question stays chat
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openHarnessDatabases } from "../../src/bootstrap/databases.js";
import { globalDatabasePath, stateDatabasePath } from "../../src/bootstrap/paths.js";
import { planIsRevisable, readPlanChanges } from "../../src/chat/plan-revision.js";
import { SteeringHandler } from "../../src/steering/steering-handler.js";
import { PipelineOrchestrator } from "../../src/pipeline/pipeline-orchestrator.js";
import { ProjectRuntimeManager } from "../../src/project/project-runtime.js";
import { closeOpenProjectStateDbs } from "@ef-harness/db";
import { uniquePipe } from "@ef-harness/test-kit";
import { createHarnessDaemon, type HarnessDaemon } from "../../src/bootstrap/daemon-server.js";
import { readSessionToken } from "../../src/bootstrap/session-token.js";
import { PipeClient } from "../bootstrap/pipe-client.js";

let running: { daemon: HarnessDaemon; client: PipeClient } | null = null;
afterEach(async () => {
  vi.restoreAllMocks();
  await running?.client.close();
  await running?.daemon.shutdown("test");
  running = null;
  closeOpenProjectStateDbs();
  for (const dir of folders.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
    } catch {
      // A file Windows still holds is left in the temp folder.
    }
  }
});

const folders: string[] = [];
function tempDir(name: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `ef-${name}-`));
  folders.push(dir);
  return dir;
}

/** The daemon from source, in this process, so the spy on the planner is the one it calls. */
async function boot(profileDir: string, workspaceDir: string): Promise<PipeClient> {
  const pipePath = uniquePipe("ef-revise");
  const daemon = createHarnessDaemon({
    profileDir,
    pipePath,
    daemonVersion: "0.0.0",
    sandboxTier: "B",
    idleMs: 0,
    handshakeMs: 2_000,
    simTask: false,
    simStepMs: 0,
    diffNote: "unused",
    largeDiffBytes: 0,
  });
  await daemon.start();
  const client = await PipeClient.connect(pipePath, readSessionToken(path.join(profileDir, "session.token")));
  running = { daemon, client };
  await client.request("project.open", { workspaceDir });
  return client;
}

async function seed(phase: "architecture" | "planning" | "plan_preview" | "stopped" | "complete"): Promise<{ profile: string; workspace: string }> {
  const profile = tempDir("revise-profile");
  const workspace = tempDir("revise-ws");
  const opened = openHarnessDatabases(globalDatabasePath(profile), stateDatabasePath(profile), "0.0.0");
  try {
    const projects = new ProjectRuntimeManager({ profileDir: profile, appVersion: "0.0.0", broker: opened.broker });
    await projects.createProject({ workspaceDir: workspace, title: "Revise" });
    projects.setPhase(phase);
    projects.close();
  } finally {
    opened.broker.close();
    opened.project.close();
    opened.telemetry.close();
  }
  return { profile, workspace };
}

describe("a change typed before the build", () => {
  it.each(["architecture", "planning", "plan_preview", "stopped"] as const)("during %s goes to the plan", async (phase) => {
    const retry = vi.spyOn(PipelineOrchestrator.prototype, "retry").mockResolvedValue({ started: true, status: "running" });
    const { profile, workspace } = await seed(phase);
    const client = await boot(profile, workspace);

    const result = (await client.request("chat.send", { text: "please add a dark mode" })) as { reply: string; routed?: boolean };
    expect(result.reply).toContain("to the plan");
    expect(retry).toHaveBeenCalledTimes(1);

    const unclear = (await client.request("chat.send", { text: "hmm" })) as { reply: string };
    expect(unclear.reply).toContain("Nothing has changed yet.");
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("a typed order to build changes nothing and says which button does it", async () => {
    const retry = vi.spyOn(PipelineOrchestrator.prototype, "retry").mockResolvedValue({ started: true, status: "running" });
    const { profile, workspace } = await seed("plan_preview");
    const client = await boot(profile, workspace);

    for (const text of ["build it", "ok, start building", "go ahead"]) {
      const result = (await client.request("chat.send", { text })) as { reply: string };
      expect(result.reply, text).toContain("Press the build button on the plan card, or type /build");
    }
    expect(retry).not.toHaveBeenCalled();
  });

  it("pipeline.stop answers when nothing is running", async () => {
    const { profile, workspace } = await seed("plan_preview");
    const client = await boot(profile, workspace);
    await expect(client.request("pipeline.stop", {})).resolves.toEqual({ stopped: false });
  });

  it("is recorded where the design reads it", async () => {
    const { revisePlan } = await import("../../src/chat/plan-revision.js");
    const { profile, workspace } = await seed("plan_preview");
    const opened = openHarnessDatabases(globalDatabasePath(profile), stateDatabasePath(profile), "0.0.0");
    const projects = new ProjectRuntimeManager({ profileDir: profile, appVersion: "0.0.0", broker: opened.broker });
    try {
      const runtime = await projects.openProject({ workspaceDir: workspace });
      let stops = 0;
      await revisePlan({
        runtime,
        text: "use a sidebar instead of tabs",
        sorted: { kind: "change", targets: [] },
        pipeline: { isRunning: () => true, stop: async () => void (stops += 1), retry: async () => undefined },
      });
      expect(stops).toBe(1);
      expect(readPlanChanges(runtime.stateDb).map((change) => change.text)).toEqual(["use a sidebar instead of tabs"]);
    } finally {
      projects.close();
      opened.broker.close();
      opened.project.close();
      opened.telemetry.close();
    }
  });

  it("saves a copy to go back to only when something is about to change, also after a stop", async () => {
    vi.spyOn(PipelineOrchestrator.prototype, "retry").mockResolvedValue({ started: true, status: "running" });
    const { profile, workspace } = await seed("stopped");
    const client = await boot(profile, workspace);
    const points = async (): Promise<number> =>
      ((await client.request("backups.list", {})) as { versions: { description: string }[] }).versions.filter((item) => item.description.startsWith("Before a plan change")).length;

    await client.request("chat.send", { text: "hmm" });
    expect(await points()).toBe(0);
    await client.request("chat.send", { text: "continue, and add a dark mode" });
    expect(await points()).toBe(1);
  });

  it("keeps every feature plan when something new is added, and none when a change cannot be placed", async () => {
    const { revisePlan } = await import("../../src/chat/plan-revision.js");
    const { loadCheckpoint, patchStage } = await import("../../src/resume/checkpoint-store.js");
    const { profile, workspace } = await seed("plan_preview");
    const opened = openHarnessDatabases(globalDatabasePath(profile), stateDatabasePath(profile), "0.0.0");
    const projects = new ProjectRuntimeManager({ profileDir: profile, appVersion: "0.0.0", broker: opened.broker });
    try {
      const runtime = await projects.openProject({ workspaceDir: workspace });
      const dir = path.dirname(runtime.stateDbPath);
      const ids = { projectId: runtime.projectId, workItemId: runtime.workItemId, decisionsHash: "h" };
      const plan = async (kind: "add" | "change"): Promise<string[]> => {
        patchStage(dir, ids, { stage: "planning", featureId: "F-Orders", feature: { completedAt: 1, inputsHash: "x", featurePlan: { featureId: "F-Orders" }, sealReceipt: {}, workerBriefs: [], hiddenChecks: [] } as never, now: 1 });
        await revisePlan({ runtime, text: `a ${kind}`, sorted: { kind, targets: [] }, pipeline: { isRunning: () => false, stop: async () => undefined, retry: async () => undefined } });
        const loaded = loadCheckpoint(dir, runtime.workItemId);
        return loaded.ok ? Object.keys(loaded.checkpoint.stages.planning?.completedFeatures ?? {}) : [];
      };
      expect(await plan("add")).toEqual(["F-Orders"]);
      expect(await plan("change")).toEqual([]);
    } finally {
      projects.close();
      opened.broker.close();
      opened.project.close();
      opened.telemetry.close();
    }
  });

  it("asks once before a change that turns an earlier answer round, and a plain yes makes it", async () => {
    const { revisePlan, answersAskedChange, onlyAcknowledges, asksOnly } = await import("../../src/chat/plan-revision.js");
    const { profile, workspace } = await seed("plan_preview");
    const opened = openHarnessDatabases(globalDatabasePath(profile), stateDatabasePath(profile), "0.0.0");
    const projects = new ProjectRuntimeManager({ profileDir: profile, appVersion: "0.0.0", broker: opened.broker });
    try {
      const runtime = await projects.openProject({ workspaceDir: workspace });
      const retry = vi.fn(async () => undefined);
      const beforeChange = vi.fn();
      const say = (text: string, against?: string) =>
        revisePlan({ runtime, text, sorted: { kind: "change", targets: [], ...(against ? { against } : {}) }, beforeChange, pipeline: { isRunning: () => false, stop: async () => undefined, retry } });
      const words = "Customers should sign in before they order.";

      const asked = await say(words, "Customers need no account.");
      expect(asked.reply).toBe("Earlier you said: “Customers need no account.” You now ask: “Customers should sign in before they order.” Shall the new one replace the earlier one? Say yes or no. Nothing has changed yet.");
      expect([retry.mock.calls.length, beforeChange.mock.calls.length, readPlanChanges(runtime.stateDb).length]).toEqual([0, 0, 0]);

      expect(answersAskedChange(runtime.stateDb, "no")).toBe(true);
      expect((await say("no")).reply).toBe("Kept as it was. Nothing has changed.");
      expect(answersAskedChange(runtime.stateDb, "yes")).toBe(false);
      expect(retry).not.toHaveBeenCalled();

      await say("Orders need an account.", "Customers need no account.");
      await say("yes");
      expect(readPlanChanges(runtime.stateDb).map((change) => change.text)).toEqual(["Orders need an account."]);
      expect(retry).toHaveBeenCalledTimes(1);
    } finally {
      projects.close();
      opened.broker.close();
      opened.project.close();
      opened.telemetry.close();
    }
    expect(["looks good", "Looks good, thanks!", "ok, that all sounds fine.", "perfect"].map(onlyAcknowledges)).toEqual([true, true, true, true]);
    expect(["looks good but add a map", "make it look good", "no"].map(onlyAcknowledges)).toEqual([false, false, false]);
    expect(["How long does the build take?", "What can a customer do?"].map(asksOnly)).toEqual([true, true]);
    expect(["Can you add a map?", "What about a map?", "How about dark mode?", "Why not add a map?", "Add a map. How long?"].map(asksOnly)).toEqual([false, false, false, false, false]);
  });

  it("answers looks good about a finished plan without asking a model, and changes nothing", async () => {
    const retry = vi.spyOn(PipelineOrchestrator.prototype, "retry").mockResolvedValue({ started: true, status: "running" });
    const classify = vi.spyOn(SteeringHandler.prototype, "classify");
    const { profile, workspace } = await seed("plan_preview");
    const client = await boot(profile, workspace);
    const sent = (await client.request("chat.send", { text: "Looks good, thanks!" })) as { messages: { text: string }[] };
    expect(sent.messages.at(-1)!.text).toBe("Good. Nothing has changed. Press Start build when you are ready.");
    expect(classify).not.toHaveBeenCalled();
    expect(retry).not.toHaveBeenCalled();
  });

  it("is told apart from a change to a build that was already started", () => {
    expect(planIsRevisable("stopped", false)).toBe(true);
    expect(planIsRevisable("stopped", true)).toBe(false);
    expect(planIsRevisable("building", true)).toBe(false);
    expect(planIsRevisable("complete", true)).toBe(false);
  });
});

describe("a change of a built app that fails", () => {
  it("is said plainly and no longer counts as a complete build", async () => {
    vi.spyOn(SteeringHandler.prototype, "classify").mockResolvedValue({ kind: "change", byWords: true } as never);
    const change = vi.spyOn(SteeringHandler.prototype, "handleChatMessage").mockRejectedValue(new Error("429 Too Many Requests: rate limit exceeded"));
    const { profile, workspace } = await seed("complete");
    const client = await boot(profile, workspace);
    const work = async () => ((await client.request("snapshot.get", {})) as { sections: { work: { lastChange?: string } } }).sections.work;
    expect((await work()).lastChange).toBeUndefined();

    const failed = (await client.request("chat.send", { text: "please add a dark mode" })) as { messages: { text: string }[] };
    expect(failed.messages.at(-1)!.text).toBe(
      "Your AI provider says there are too many requests. Wait a minute. Then send your message again. The message is saved.",
    );
    expect((await work()).lastChange).toBe("failed");

    change.mockResolvedValue({ routed: "note", reply: "Noted.", turnId: null } as never);
    await client.request("chat.send", { text: "please add a dark mode" });
    expect((await work()).lastChange).toBeUndefined();
  });
});
