// covers: AREA-CONN — one continuous run with Antigravity as the only connection: warning, idea, questions, spec, plan,
// plan review, approval, coding, landing, final audit, finished. A stand-in `agy` answers; no real one and no provider.
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { assertNothingOpenIn, tempProfile } from "../bootstrap/support.js";
import { startAgyStandIn } from "./antigravity-standin.js";
import { answerQuestions, approveAndStart, buildEnd, expectOwnFileKept, git, planEnd, planNow, projectDir, sendIdea, settled, snapshot, waitFor } from "./gate-steps.js";
import { plannedSteps } from "./good-model.js";
import { bootRun } from "./scripted-host.js";

vi.setConfig({ testTimeout: 600_000, hookTimeout: 120_000 });

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("Antigravity as the only connection, from an idea to a finished app", () => {
  it("does nothing before the warning is accepted, then does every job", async () => {
    const bin = tempProfile("ef agy only bin ");
    const agy = await startAgyStandIn(bin);
    vi.stubEnv("PATH", `${bin}${path.delimiter}${process.env.PATH ?? ""}`);
    vi.stubEnv("AGY_STANDIN", agy.url);
    for (const name of Object.keys(process.env)) if (/_API_KEY$/.test(name)) vi.stubEnv(name, "");
    // Anything that leaves this computer would be a provider asked.
    const outside: string[] = [];
    const real = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      if (/^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(url)) return real(input, init);
      outside.push(url);
      // Answered "not found" so that nothing leaves this computer.
      return Promise.resolve(new Response("", { status: 404 }));
    });

    const run = await bootRun({ noHostRoles: true });
    try {
      await run.call("connections.setRouting", { activeBackend: { kind: "cli", id: "antigravity", model: "default", effort: "high" } });

      // Not accepted yet: the idea gets the reason, and nothing starts.
      const refused = await sendIdea(run);
      expect(`${refused.error ?? ""}${refused.reply ?? ""}`).toContain("read its warning");
      expect(agy.calls).toEqual([]);
      expect((await planNow(run)).planPreview.available).not.toBe(true);

      await run.call("connections.setGeminiOptIn", { cliId: "antigravity", enabled: true });
      agy.state.accepted = true;

      const sent = String(((await run.call("chat.send", { text: run.idea })) as { reply?: string }).reply ?? "");
      expect(sent).toContain("Next question");
      await answerQuestions(run);
      const planned = await planEnd(run, 240_000);
      expect(planned, planned.error ?? "").toMatchObject({ available: true });
      const plan = (await planNow(run)).plan;
      expect(plan.tasks.length).toBeGreaterThan(0);
      const answers = await settled(run);
      expect(answers).toBeGreaterThan(0);
      const planning = agy.calls.length;
      expect(planning).toBeGreaterThan(2);
      expect(agy.calls.map((call) => call.mode)).not.toContain("accept-edits");

      const from = run.events.length;
      await approveAndStart(run);
      const built = await buildEnd(run, from, 400_000);
      const trail = run.events.slice(from).filter((event) => /landed|held|failed|rejected|audit|wiring|paused|completed/.test(event.type)).map((event) => `\n${event.type} ${JSON.stringify(event.payload).slice(0, 600)}`).join("");
      expect(built.failedTaskIds, trail).toEqual([]);
      expect(built.status, trail).toBe("completed");
      const ended = run.events.slice(from).filter((event) => event.type === "build.completed").at(-1)?.payload as { finalAudit?: { ran?: boolean; reason?: string; notChecked?: string[] } };
      expect(ended.finalAudit?.ran, ended.finalAudit?.reason).toBe(true);
      expect(ended.finalAudit?.notChecked ?? []).toEqual([]);
      await waitFor("the finished state", 30_000, async () => ((await snapshot(run)).project.phase === "complete" ? true : undefined));

      // The work is in the project's git, and the person's file is as it was.
      const files = git(projectDir(run), "ls-tree", "-r", "--name-only", "harness/integration");
      for (const file of ["src/core/index.ts", ...[...plannedSteps].map((step) => `src/core/${step}.ts`)]) expect(files).toContain(file);
      expect(git(projectDir(run), "show", "harness/integration:src/core/standup1.ts")).toContain("function standup1");
      expectOwnFileKept(run);

      // Every role went through agy: questions, spec, plan and its review, coding, and the last review of the finished code.
      const said = agy.calls.map((call) => call.said).join("\n");
      for (const stage of ["opening-review@1", "clarify@1", "product-plan@1", "system architect", "architecture-walk@1", "executing feature-planner@1", "executing oracle-author@1", "task-author@1", "task-walk@1", "final-project-auditor@1"]) expect(said).toContain(stage);
      const coded = agy.calls.filter((call) => call.mode === "accept-edits");
      expect(coded.length).toBeGreaterThanOrEqual(plannedSteps.size);
      expect(coded.some((call) => call.response === "" && call.files.length > 0)).toBe(true);
      // The model asked for, with the warning accepted and no flag that skips agy's own permissions.
      for (const call of agy.calls) {
        expect(call.accepted).toBe(true);
        expect(call.argv).toEqual(expect.arrayContaining(["--model", "gemini-4-hydrogen-high"]));
        expect(call.argv).not.toContain("--dangerously-skip-permissions");
      }
      // And no other provider was called or asked for.
      expect(run.requests).toEqual([]);
      // Research reads public documentation pages; nothing else is asked for.
      expect(outside.filter((url) => !url.startsWith("https://developer.mozilla.org/"))).toEqual([]);
      const models = run.events.filter((event) => event.type.startsWith("model.thinking.") && typeof event.payload.model === "string").map((event) => String(event.payload.model));
      expect(models.filter((model) => !model.startsWith("antigravity/"))).toEqual([]);
      console.log(`stand-in agy calls: ${String(planning)} up to the plan, ${String(agy.calls.length - planning)} in the build (${String(coded.length)} coding)`);
    } finally {
      await run.call("build.stop", {}, `close-${String(Date.now())}`).catch(() => undefined);
      await run.stop();
      await agy.close();
      assertNothingOpenIn(run.root, bin);
      for (const dir of [run.root, bin]) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });
});
