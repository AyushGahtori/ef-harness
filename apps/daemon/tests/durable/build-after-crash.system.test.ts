// covers: AREA-DURABLE — after a build that crashed or failed, /build and /resume go on, and the end is kept for the chat.
// The backend runs as its own process, from the built files, and only that process is killed.
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { answerQuestions, approveAndStart, buildEnd, planEnd, sendIdea, snapshot, waitFor } from "../bug-gate/gate-steps.js";
import { bootRun, type Answer, type GateRun } from "../bug-gate/scripted-host.js";

const MAIN = fileURLToPath(new URL("../../dist/bootstrap/harnessd-main.js", import.meta.url));

vi.setConfig({ testTimeout: 900_000, hookTimeout: 120_000 });

/** A coder that never answers: the build stays in the middle of its first task. */
const hangs: Answer = (request) => (request.role === "worker" ? "silent" : undefined);
/** A coder that answers with nothing usable: every task fails. */
const useless: Answer = (request) => (request.role === "worker" ? { text: "I cannot do that." } : undefined);

const takeEnd = async (run: GateRun) => ((await run.call("build.takeEnd")) as { end: { type: string; payload: { status?: string } } | null }).end;

async function planned(): Promise<GateRun> {
  const run = await bootRun({ processFrom: MAIN });
  await sendIdea(run);
  await answerQuestions(run);
  expect(await planEnd(run)).toMatchObject({ available: true });
  return run;
}

/** Waits until the coder has been asked, so the kill lands in the middle of a task. */
const inATask = (run: GateRun) => waitFor("a coding task", 180_000, async () => (run.requests.some((request) => request.role === "worker") ? true : undefined));

/** The two commands, as the chat sends them. */
const slashBuild = (run: GateRun) => run.call("build.start", { wait: false, crew: "allow-internet" }, `again-${String(Date.now())}`);
const slashResume = (run: GateRun) => void run.call("build.resume", { action: "Resume" }).catch(() => undefined);

async function finishes(run: GateRun, command: (run: GateRun) => unknown, what: string): Promise<void> {
  run.behave(undefined);
  const from = run.events.length;
  await command(run);
  const end = await buildEnd(run, from, 600_000);
  expect(end.status, `${what}: ${end.detail}`).toBe("completed");
}

for (const [name, command] of [["/build", slashBuild], ["/resume", slashResume]] as const) {
  describe(`${name} after a build that did not finish`, () => {
    it("goes on after the backend was killed in the middle of a task", async () => {
      expect(fs.existsSync(MAIN), "run pnpm build first").toBe(true);
      let run = await planned();
      try {
        run.behave(hangs);
        await approveAndStart(run);
        await inATask(run);
        run = await run.crash();
        const workspace = ((await snapshot(run)).project as { phase: string }).phase;
        // The end is kept for the chat, once.
        const end = await waitFor("the kept end", 60_000, async () => (await takeEnd(run)) ?? undefined);
        expect(end.type, `phase ${workspace}`).toBe("recovery.unexpected_end");
        expect(await takeEnd(run)).toBeNull();
        await finishes(run, command, `${name} after a crash`);
      } finally {
        await run.close();
      }
    });

    it("goes on after the build failed", async () => {
      const run = await planned();
      try {
        run.behave(useless);
        const from = run.events.length;
        await approveAndStart(run);
        const failed = await buildEnd(run, from, 600_000);
        expect(failed.status, failed.detail).toBe("failed");
        const end = await takeEnd(run);
        expect(end?.payload.status).toBe("failed");
        expect(await takeEnd(run)).toBeNull();
        await finishes(run, command, `${name} after a failed build`);
      } finally {
        await run.close();
      }
    });
  });
}
