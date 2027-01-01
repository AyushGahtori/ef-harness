// covers: EF Center plan Phase 0 — records one plan and build as the backend sends it, for the screen replay test
//
// Runs only when asked: set EF_RECORD=1 and run this file. The AI is scripted; the pipe, events, git, checks and
// merge are real. Folders and user names are replaced before the file is written.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { inProcessDaemon } from "@ef-harness/test-kit";
import { preloadDaemonBundle } from "@ef-harness/test-kit";
import { ApprovalGateStore } from "../../src/pipeline/approval-gate.js";
import type { ProjectRuntimeManager } from "../../src/project/project-runtime.js";
import { createModelGateway } from "../../src/models/model-gateway.js";
import { scriptedArchitectModel, seedSettledDiscoveryDecisions } from "../pipeline/offline-pipeline-fixture.js";

preloadDaemonBundle();

const target = path.resolve(import.meta.dirname, "../../../renderer/tests/fixtures/ef-center-run.json");
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Replaces temp folders, the home folder and the user name in every string. */
function scrub(value: unknown, swaps: ReadonlyArray<readonly [string, string]>): unknown {
  if (typeof value === "string") {
    let text = value;
    for (const [from, to] of swaps) {
      for (const form of [from, from.replaceAll("\\", "/"), from.toLowerCase()]) text = text.split(form).join(to);
    }
    return text;
  }
  if (Array.isArray(value)) return value.map((item) => scrub(item, swaps));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, scrub(item, swaps)]));
  }
  return value;
}

describe.skipIf(!process.env.EF_RECORD)("record an EF Center run", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup().catch(() => undefined);
  });

  it("records planning and a build", async () => {
    // EF_RECORD_KEEP=<folder> leaves the project behind, for looking at the screens by hand.
    const keep = process.env.EF_RECORD_KEEP;
    const profile = keep ? path.join(keep, "profile") : fs.mkdtempSync(path.join(os.tmpdir(), "ef-record-"));
    const workspace = keep ? path.join(keep, "ws") : fs.mkdtempSync(path.join(os.tmpdir(), "ef-record-ws-"));
    for (const dir of [profile, workspace]) fs.mkdirSync(dir, { recursive: true });
    const daemon = await inProcessDaemon({
      profileDir: profile,
      modelGateway: createModelGateway({}),
      simTask: false,
      probeOnStartup: false,
      autoTriggerPipeline: false,
      openCodeBinaryPath: "no-such-opencode-binary",
      buildRunOptions: {
        skipPhase0: true,
        maxRetriesPerTask: 0,
        taskExecutor: async (ctx) => {
          fs.mkdirSync(path.join(ctx.worktreePath, "src"), { recursive: true });
          fs.writeFileSync(path.join(ctx.worktreePath, "src", `${ctx.taskId.replace(/[^a-z0-9]+/gi, "-")}.ts`), "export const done = true;\n", "utf8");
        },
      },
    });
    cleanups.push(async () => {
      await daemon.close();
      if (keep) return;
      for (const dir of [profile, workspace]) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    });
    await daemon.hello();
    await daemon.call("project.create", { workspaceDir: workspace, title: "Team standups" });

    const events: unknown[] = [];
    void (async () => {
      for await (const event of daemon.events()) events.push(event);
    })().catch(() => undefined);

    const steps: Array<{ name: string; eventCount: number; snapshot: unknown }> = [];
    const capture = async (name: string): Promise<void> => {
      // Past the settle look, so every change has been sent.
      await wait(4_000);
      const snapshot = await daemon.call("snapshot.get", { project: "m1" });
      steps.push({ name, eventCount: events.length, snapshot });
    };
    await capture("created");

    // Reaching inside is the only way to give planning a scripted architect.
    const inside = daemon.raw as unknown as {
      currentContext(): { pipeline: { architectModel: unknown; allowDeterministicFallback: boolean; run(input: { discoveryReadiness: unknown }): Promise<unknown> } };
      projectRuntime: ProjectRuntimeManager;
    };
    const context = inside.currentContext();
    context.pipeline.architectModel = scriptedArchitectModel();
    context.pipeline.allowDeterministicFallback = true;
    const runtime = inside.projectRuntime.activeProject()!;
    const outcome = await context.pipeline.run({ discoveryReadiness: seedSettledDiscoveryDecisions(runtime) });
    await capture("planned");

    new ApprovalGateStore(runtime.stateDb).approveStart({ explicitStartBuildClick: true });
    runtime.stateDb.setMeta("sandbox_run_unsandboxed", "true");
    // The temporary project only ever runs the scripted worker, so it takes the network opt-in.
    const answered = await daemon.call("build.start", { project: "m1", crew: "allow-internet" }, "op-record-build");
    console.log("SEEN answered", JSON.stringify(answered).slice(0, 600));
    await expect
      .poll(() => (events as Array<{ type: string }>).some((event) => /^build\.(completed|paused|stopped)$/.test(event.type)), { timeout: 30_000, interval: 250 })
      .toBe(true)
      .finally(() => {
        const counts: Record<string, number> = {};
        for (const event of events as Array<{ type: string }>) counts[event.type] = (counts[event.type] ?? 0) + 1;
        console.log("SEEN counts", JSON.stringify(counts));
        for (const name of fs.readdirSync(profile, { recursive: true }) as string[]) {
          if (!/\.(log|ndjson|jsonl)$/.test(name)) continue;
          const lines = fs.readFileSync(path.join(profile, name), "utf8").split("\n").filter((line) => /error|warn|build/i.test(line));
          for (const line of lines.slice(-8)) console.log("SEEN log", name, line.slice(0, 700));
        }
      });
    await capture("built");

    const home = os.homedir();
    const swaps = [
      [workspace, "C:/work/standups"],
      [fs.realpathSync.native(workspace), "C:/work/standups"],
      [profile, "C:/profile"],
      [fs.realpathSync.native(profile), "C:/profile"],
      [os.tmpdir(), "C:/temp"],
      [path.resolve(import.meta.dirname, "../../../.."), "C:/ef-harness"],
      [home, "C:/Users/owner"],
      [os.userInfo().username, "owner"],
    ] as const;
    const clean = scrub({ planOutcome: (outcome as { status: string }).status, steps, events }, swaps);
    if (keep) return;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, `${JSON.stringify(clean)}\n`, "utf8");

    const counts: Record<string, number> = {};
    for (const event of events as Array<{ type: string }>) counts[event.type] = (counts[event.type] ?? 0) + 1;
    console.log("outcome", (outcome as { status: string }).status, "events", events.length, JSON.stringify(counts), "bytes", fs.statSync(target).size);
  });
});
