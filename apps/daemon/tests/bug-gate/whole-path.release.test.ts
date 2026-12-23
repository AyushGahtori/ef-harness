// covers: bug gate (backend plan, section 14) — the whole path on the real backend with a scripted model: idea,
// questions, planning, approval, building, checks, a finished result, then close and open again.
// The gate asks for 20 passes in a row: EF_GATE_RUNS=20 (default 1).
import { plannedSteps } from "./good-model.js";
import { describe, expect, it, vi } from "vitest";
import {
  answerQuestions,
  approveAndStart,
  buildEnd,
  expectOwnFileKept,
  git,
  planEnd,
  planNow,
  projectDir,
  sendIdea,
  settled,
  snapshot,
  waitFor,
} from "./gate-steps.js";
import { bootRun } from "./scripted-host.js";

// A real build: git worktrees, sandboxed checks and the final audit.
vi.setConfig({ testTimeout: 1_200_000, hookTimeout: 120_000 });

const RUNS = Math.max(1, Number(process.env.EF_GATE_RUNS ?? 1) || 1);

describe("the whole path", () => {
  it.each(Array.from({ length: RUNS }, (_, index) => index + 1))("goes from an idea to a finished app (run %i)", async () => {
    let run = await bootRun();
    try {
      const sent = await sendIdea(run);
      expect(sent.error).toBeUndefined();
      expect(sent.reply).toContain("Next question");
      await answerQuestions(run);

      const planned = await planEnd(run);
      expect(planned, planned.error ?? "").toMatchObject({ available: true });
      expect((await planNow(run)).plan.tasks.length).toBeGreaterThan(0);
      const answers = await settled(run);
      expect(answers).toBeGreaterThan(0);

      let from = run.events.length;
      await approveAndStart(run);

      // Pause after the first finished task, then resume.
      await waitFor("a first finished task", 300_000, async () => {
        const seen = run.events.slice(from);
        if (seen.some((event) => event.type === "build.task_accepted")) return true;
        // A build that has already ended will never finish a task: say why now, not after five minutes.
        const over = seen.find((event) => ["build.completed", "build.failed", "build.paused"].includes(event.type));
        if (over) throw new Error(`the build ended before any task: ${over.type} ${JSON.stringify(over.payload).slice(0, 600)}`);
        return undefined;
      });
      await run.call("build.pauseProject", { projectId: (await snapshot(run)).project.projectId });
      const paused = await buildEnd(run, from, 180_000);
      expect(paused.status, paused.message).toBe("paused");
      // The pause is announced at once; the running step then winds down and the run reports its end.
      await waitFor("the end of the paused run", 180_000, async () =>
        run.events.slice(from).some((event) => event.type === "build.completed") ? true : undefined,
      );
      expect((await snapshot(run)).project.phase).toBe("paused");
      from = run.events.length;
      // build.resume answers only when the whole resumed build has ended, so the events are followed instead.
      void run.call("build.resume", { action: "Resume" }).catch(() => undefined);

      const built = await buildEnd(run, from, 700_000);
      expect(built.failedTaskIds, built.message).toEqual([]);
      expect(built.status, built.detail + run.events.filter((event) => /merge|land|audit|wiring|task_accepted|task_held|task_failed|task_started|paused|resum|wave_scheduled|completed/.test(event.type)).map((event) => `\n${event.type} ${JSON.stringify(event.payload).slice(0, 500)}`).join("")).toBe("completed");
      // "Completed" must mean the finished app was checked, not that the check fell over.
      const ended = run.events.slice(from).filter((event) => event.type === "build.completed").at(-1)?.payload as { finalAudit?: { ran?: boolean; reason?: string; notChecked?: string[] } };
      expect(ended.finalAudit?.ran, ended.finalAudit?.reason).toBe(true);
      expect(ended.finalAudit?.notChecked ?? []).toEqual([]);
      await waitFor("the finished state", 30_000, async () => ((await snapshot(run)).project.phase === "complete" ? true : undefined));

      // The finished result: every step's code and the wiring are committed, and the person's file is as it was.
      const files = git(projectDir(run), "ls-tree", "-r", "--name-only", "harness/integration");
      for (const file of ["src/core/index.ts", ...[...plannedSteps].map((step) => `src/core/${step}.ts`)]) expect(files).toContain(file);
      expect(git(projectDir(run), "show", "harness/integration:src/core/standup1.ts")).toContain("function standup1");
      expectOwnFileKept(run);

      // Close and open again: the same project, still finished, with the same answers.
      run = await run.reopen();
      await run.call("project.open", { workspaceDir: projectDir(run) });
      expect((await snapshot(run)).project.phase).toBe("complete");
      expect(await settled(run)).toBe(answers);
      expectOwnFileKept(run);
    } finally {
      await run.close();
    }
  });
});
