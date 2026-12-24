// covers: bug gate (backend plan, section 14) — the whole path while the model misbehaves at one step. Every case ends
// stopped with a plain message, or recovered: no hang, no crash, no silent success, no erased answer, no deleted file.
import { describe, expect, it, vi } from "vitest";
import {
  answerQuestions,
  approveAndStart,
  buildEnd,
  expectOwnFileKept,
  expectPlain,
  git,
  planEnd,
  planNow,
  projectDir,
  sendIdea,
  settled,
  snapshot,
  waitFor,
} from "./gate-steps.js";
import { goodAnswer } from "./good-model.js";
import { bootRun, type Answer, type GateRun, type ModelRequest, type Said } from "./scripted-host.js";

vi.setConfig({ testTimeout: 600_000, hookTimeout: 120_000 });

/** The first half of the good reply. For the coding model the reply is whole but the files it writes are half files. */
function half(request: ModelRequest): Said {
  // The app asks again after a cut reply. That request quotes only the broken text, so there is nothing to build a
  // whole reply from: it is cut off again.
  if (request.text.includes("Format repair for ")) return { text: '{"question_id":', finishReason: "length" };
  const good = goodAnswer(request).text;
  if (request.role !== "worker") return { text: good.slice(0, Math.ceil(good.length / 2)), finishReason: "length" };
  const reply = JSON.parse(good) as { tool_calls: { arguments: { content?: string } }[] };
  for (const call of reply.tool_calls) {
    const content = call.arguments.content;
    if (content !== undefined) call.arguments.content = content.slice(0, Math.ceil(content.length / 2));
  }
  return { text: JSON.stringify(reply) };
}

/** The committed text of a file, or "" when the build never got that far. */
function landed(run: GateRun, file: string): string {
  try {
    return git(projectDir(run), "show", `harness/integration:${file}`);
  } catch {
    return "";
  }
}

const KINDS: ReadonlyArray<readonly [string, (request: ModelRequest) => Said]> = [
  ["sends broken JSON", () => ({ text: '{"schema": "x", "tasks": [{"id": ' })],
  ["answers with nothing", () => ({ text: "" })],
  ["refuses", () => ({ text: "I can't help with that request.", finishReason: "content_filter" })],
  ["times out", () => ({ error: "Host request models.generate timed out after 120000ms" })],
  ["sends the wrong shape", () => ({ text: '{"answer":"sure","items":[1,2,3]}' })],
  ["is rate limited", () => ({ error: "429 Too Many Requests: rate limit exceeded" })],
  ["stops half way through a file", half],
];

const isQuestion = (request: ModelRequest) => request.role.startsWith("discovery");
const PLANNING: ReadonlyArray<readonly [string, (request: ModelRequest) => boolean]> = [
  ["designing the app", (request) => request.role === "architect"],
  ["writing the tasks and checks", (request) => request.role === "featurePlanner" || request.role === "planner"],
];

/** Says how the step ended when the bad model was never reached, so a failure in a long run names its cause. */
const askedNote = (run: GateRun, end: object): string =>
  `the bad model was asked; ended ${JSON.stringify(end).slice(0, 600)}; roles asked: ${[...new Set(run.requests.map((request) => request.role))].join(", ")}`;

const only =
  (matches: (request: ModelRequest) => boolean, bad: (request: ModelRequest) => Said): Answer =>
  (request) =>
    matches(request) ? bad(request) : undefined;

async function withRun(answer: Answer | undefined, body: (run: GateRun) => Promise<void>): Promise<void> {
  const run = await bootRun(answer ? { answer } : {});
  try {
    await body(run);
  } finally {
    await run.close();
  }
}

/** A run with a good model up to the finished plan. Returns the number of answers, which must never go down. */
async function planned(run: GateRun): Promise<number> {
  await sendIdea(run);
  await answerQuestions(run);
  expect(await planEnd(run)).toMatchObject({ available: true });
  return settled(run);
}

describe.each(KINDS)("a model that %s", (_kind, bad) => {
  it("while asking the questions: the person can carry on, and keeps every answer", async () => {
    await withRun(only(isQuestion, bad), async (run) => {
      const sent = await sendIdea(run);
      expectPlain(sent.error ?? sent.reply);
      const before = await settled(run);
      expectOwnFileKept(run);

      // The model is well again: the same project carries on to a plan.
      run.behave(undefined);
      if (sent.error !== undefined) {
        const again = (await run.call("chat.send", { text: run.idea })) as { reply?: string };
        expectPlain(again.reply);
      }
      await answerQuestions(run);
      expect(await planEnd(run)).toMatchObject({ available: true });
      expect(await settled(run)).toBeGreaterThanOrEqual(before);
      expectOwnFileKept(run);
    });
  });

  it.each(PLANNING)("while %s: it says why it stopped, or recovers, and a retry finishes the plan", async (_step, matches) => {
    await withRun(only(matches, bad), async (run) => {
      await sendIdea(run);
      await answerQuestions(run);
      const answers = await settled(run);
      const end = await planEnd(run, 240_000);
      expect(run.requests.some(matches), askedNote(run, end)).toBe(true);
      expect(await settled(run)).toBe(answers);
      expectOwnFileKept(run);

      if (end.available) {
        // Recovered. It must be a real plan.
        expect((await planNow(run)).plan.tasks.length).toBeGreaterThan(0);
        return;
      }
      expectPlain(end.error);
      run.behave(undefined);
      await run.call("plan.retry", { wait: false });
      await waitFor("the retried plan", 180_000, async () => ((await planNow(run)).planPreview.available ? true : undefined));
      expect(await settled(run)).toBe(answers);
    });
  });

  it("while writing the code: the build stops with a plain message and claims no success", async () => {
    await withRun(only((request) => request.role === "worker", bad), async (run) => {
      const answers = await planned(run);
      const from = run.events.length;
      await approveAndStart(run);
      const end = await buildEnd(run, from, 480_000);
      expect(run.requests.some((request) => request.role === "worker"), askedNote(run, end)).toBe(true);
      expect(end.status, end.message).not.toBe("completed");
      expectPlain(end.message);
      await waitFor("a stopped state", 30_000, async () => ((await snapshot(run)).project.phase === "building" ? undefined : true));
      expect((await snapshot(run)).project.phase).not.toBe("complete");
      expect(await settled(run)).toBe(answers);
      // Nothing the bad model wrote was accepted as a step of the app.
      expect(landed(run, "src/core/standup1.ts")).not.toContain("return `standup1:${value}`");
      expectOwnFileKept(run);
    });
  });
});

describe("a model that never answers", () => {
  it("while designing the app: Stop ends it", async () => {
    await withRun(only((request) => request.role === "architect", () => "silent"), async (run) => {
      await sendIdea(run);
      await answerQuestions(run);
      const answers = await settled(run);
      await waitFor("the design call", 60_000, async () => (run.requests.some((request) => request.role === "architect") ? true : undefined));
      await run.call("pipeline.stop", {});
      const end = await planEnd(run, 60_000);
      expect(end.available).toBe(false);
      expect(await settled(run)).toBe(answers);
      expectOwnFileKept(run);
      run.behave(undefined);
      await run.call("plan.retry", { wait: false });
      await waitFor("the retried plan", 180_000, async () => ((await planNow(run)).planPreview.available ? true : undefined));
    });
  });

  it("while writing the code: Stop ends it", async () => {
    await withRun(only((request) => request.role === "worker", () => "silent"), async (run) => {
      const answers = await planned(run);
      const from = run.events.length;
      await approveAndStart(run);
      await waitFor("the first coding call", 300_000, async () => (run.requests.some((request) => request.role === "worker") ? true : undefined));
      await run.call("build.stop", {}, "stop-silent-model");
      // The call in flight may be waited out (its limit is 120 s), but the run must then end and say so.
      const asked = Date.now();
      const end = await buildEnd(run, from, 300_000);
      expect(end.status, end.message).not.toBe("completed");
      expectPlain(end.message);
      await waitFor("a stopped state", 30_000, async () => ((await snapshot(run)).project.phase === "building" ? undefined : true));
      expect((await snapshot(run)).project.phase).not.toBe("complete");
      expect(await settled(run)).toBe(answers);
      expectOwnFileKept(run);
    });
  });
});
