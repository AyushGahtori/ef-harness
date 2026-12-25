// covers: a worker's own test that is wrong never ends a build: the plan's checks judge, and the test is removed openly
import { describe, expect, it, vi } from "vitest";
import { goodAnswer } from "./good-model.js";
import { answerQuestions, approveAndStart, buildEnd, git, planEnd, projectDir, sendIdea, settled } from "./gate-steps.js";
import { bootRun, type Answer } from "./scripted-host.js";

vi.setConfig({ testTimeout: 1_200_000, hookTimeout: 120_000 });

/** Calls the code and expects something it never returns: only running it shows that. */
const wrong = (file: string): string => {
  const source = file.replace(/^tests\/([^/]+)\/(.+)\.test\.ts$/, "../../src/$1/$2.ts");
  return `import { test } from "node:test";\nimport assert from "node:assert";\nimport * as code from "${source}";\n\ntest("wrong", () => assert.equal(Object.keys(code).join(","), "nothing like this"));\n`;
};
/** Asserts a constant and calls nothing: the static audit refuses it. */
const EMPTY = 'import { test } from "node:test";\nimport assert from "node:assert";\n\ntest("empty", () => assert.equal(1, 1));\n';

/** The well-behaved model, except for what it writes into a task's test file. */
const testsOf = (content: (file: string) => string): Answer => (request) => {
  if (request.role !== "worker") return undefined;
  const said = goodAnswer(request) as { text: string };
  const turn = JSON.parse(said.text) as { tool_calls: { arguments: { path?: string; content?: string } }[] };
  for (const call of turn.tool_calls) if (call.arguments.path?.startsWith("tests/")) call.arguments.content = content(call.arguments.path);
  return { text: JSON.stringify(turn) };
};

describe("a task's own test that stays wrong", () => {
  it.each([["fails when it is run", wrong], ["is refused as empty", () => EMPTY]] as const)("%s: it is removed, said in the activity, and the app completes", async (_name, content) => {
    const run = await bootRun({ answer: testsOf(content) });
    try {
      await sendIdea(run);
      await answerQuestions(run);
      expect((await planEnd(run)).available).toBe(true);
      await settled(run);
      const from = run.events.length;
      await approveAndStart(run);
      const built = await buildEnd(run, from, 800_000);
      expect(built.status, built.detail + run.events.slice(from).filter((event) => /task_failed|task_held|task_test|task_verified/.test(event.type)).map((event) => `\n${event.type} ${JSON.stringify(event.payload).slice(0, 700)}`).join("")).toBe("completed");
      const dropped = run.events.slice(from).filter((event) => event.type === "build.task_test_dropped").map((event) => String(event.payload.file));
      expect(dropped.length).toBeGreaterThan(0);
      const files = git(projectDir(run), "ls-tree", "-r", "--name-only", "harness/integration");
      for (const file of dropped) expect(files).not.toContain(file);
    } finally {
      await run.close();
    }
  });
});
