// covers: AREA-STEER — B7: what a person types during a build is acted on, or answered with what did not happen
import { describe, expect, it, afterEach } from "vitest";
import { closeOpenProjectStateDbs, openProjectStateDb, type ProjectStateDb } from "@ef-harness/db";
import { tempDir } from "@ef-harness/test-kit";
import { readLeftOut } from "../../src/execution/held-tasks.js";
import { SteeringHandler } from "../../src/steering/steering-handler.js";
import type { ActiveProjectRuntime } from "../../src/project/project-runtime.js";

afterEach(() => closeOpenProjectStateDbs());

const TASKS = [
  { id: "task-save", title: "Save button on the editor", state: "CODING" },
  { id: "task-login", title: "Login screen", state: "READY" },
  { id: "task-header", title: "Header border", state: "READY" },
] as const;

function project(answer?: (text: string) => unknown) {
  const root = tempDir("chat-requests");
  const db: ProjectStateDb = openProjectStateDb({ rootDir: root, projectId: "p" });
  const run = (sql: string, params: readonly (string | number)[] = []) => db.writer.prepare(sql).run(params);
  run("INSERT INTO change_sets(id, rev, origin, author, created_at, summary) VALUES ('c', 1, 'chat', 'steering', 1, 's')");
  for (const task of TASKS) {
    run("INSERT INTO nodes(id, kind, version, content_hash, title, text, fields, status, change_set, created_rev, updated_rev) VALUES (?, 'task', 1, 'h', ?, ?, '{}', 'active', 'c', 1, 1)", [task.id, task.title, task.title]);
    run("INSERT INTO task_runtime(task, feature, state, level, epoch, submission_pending, updated_rev) VALUES (?, ?, ?, 'L1', 1, 0, 1)", [task.id, `F-${task.id}`, task.state]);
  }
  const calls = { paused: 0, stopped: 0 };
  const runtime = { projectId: "p", stateDb: db, stateDbPath: db.databasePath, workspaceDir: root, phase: "building" } as unknown as ActiveProjectRuntime;
  const handler = new SteeringHandler({
    projectRuntime: {
      beginChatTurn: () => ({ assistant: { id: "turn" } }),
      completeAssistantTurn: () => undefined,
    } as never,
    modelGateway: {
      spentMicroUsd: () => 0,
      adapterForRole: () => ({
        completeJson: async (input: { messages: readonly { text: string }[]; feature?: string }) => {
          if (!answer || input.feature !== "steering") throw new Error("no model");
          return { parsed: answer(input.messages[0]!.text) };
        },
      }),
    } as never,
    buildCoordinator: {
      pauseAll: async () => void (calls.paused += 1),
      stop: async () => void (calls.stopped += 1),
      runningTasks: new Map(),
      heldNotes: new Map(),
      requeued: new Set(),
      loadWaveTasks: () => (db.writer.prepare("SELECT n.id AS taskId, n.title AS title, r.state AS state FROM nodes n JOIN task_runtime r ON r.task = n.id").all([]) as object[]).map((row) => ({ ...row, dependsOn: [] })),
    } as never,
  });
  const all = (sql: string) => db.writer.prepare(sql).all([]) as Array<Record<string, string>>;
  const say = async (text: string) => {
    const result = await handler.handleChatMessage(runtime, text);
    const tasks = all("SELECT n.id AS id, n.fields AS fields, n.text AS text FROM nodes n WHERE n.kind = 'task' ORDER BY n.id");
    const added = tasks.filter((task) => !TASKS.some((seed) => seed.id === task.id));
    return {
      reply: result.reply,
      paused: result.paused,
      stopped: result.stopped,
      /** Seeded tasks that now carry the request. */
      edited: tasks.filter((task) => String(task.fields).includes("user_changes") && !added.includes(task)).map((task) => task.id),
      followUps: added.filter((task) => String(task.fields).includes('"follows"')).map((task) => (JSON.parse(task.fields!) as { follows: string }).follows),
      added: added.filter((task) => !String(task.fields).includes('"follows"')).length,
      held: result.paused || result.stopped ? [] : all("SELECT task FROM task_holds ORDER BY task").map((row) => row.task!),
      calls,
    };
  };
  return { say, handler, runtime, db };
}

interface Effect {
  readonly edited?: readonly string[];
  readonly followUps?: readonly string[];
  readonly added?: number;
  readonly held?: readonly string[];
  readonly halt?: "paused" | "stopped";
  readonly reply?: RegExp;
}

const SAVE: Effect = { followUps: ["task-save"], reply: /task-save/ };
const ASKS: Effect = { reply: /\? Nothing has changed yet\./ };
const ANSWER: Effect = { reply: /Nothing was changed\./ };

/** With no model: the keyword fallback. */
const TABLE: ReadonlyArray<readonly [string, Effect]> = [
  ["please fix the save button", SAVE],
  ["the save button does nothing", SAVE],
  ["the save button is broken", SAVE],
  ["can you fix the save button?", SAVE],
  ["delete the header border", { edited: ["task-header"], reply: /task-header/ }],
  ["remove the border", { edited: ["task-header"], reply: /task-header/ }],
  ["rename the login screen to Sign in", { edited: ["task-login"], reply: /task-login/ }],
  ["fix the crash on login", { edited: ["task-login"], reply: /task-login/ }],
  ["implement a dark theme", { added: 1, reply: /task-steer-/ }],
  ["make the buttons blue", SAVE],
  ["the footer is missing", { added: 1, reply: /task-steer-/ }],
  ["add a pause button", { added: 1, reply: /Added new feature/ }],
  ["add a stop button to the timer", { added: 1 }],
  ["Add new feature export CSV reports", { added: 1, reply: /Added new feature/ }],
  ["I also want a new favourites list", { added: 1 }],
  ["stop the header from flashing", { edited: ["task-header"] }],
  ["remove the login feature", { held: ["task-login"], reply: /Held back.*task-login/ }],
  ["undo the save button", { followUps: ["task-save"], reply: /task-save/ }],
  ["pause", { halt: "paused", reply: /paused/i }],
  ["please pause", { halt: "paused" }],
  ["pause the build", { halt: "paused" }],
  ["stop", { halt: "stopped", reply: /stop/i }],
  ["stop everything", { halt: "stopped" }],
  ["stop building", { halt: "stopped" }],
  ["What is the current build status?", ANSWER],
  ["how much have we spent", ANSWER],
  ["why is it slow?", ANSWER],
  ["thanks, that looks good", { reply: /^OK\. Nothing was changed\.$/ }],
  ["hi", ANSWER],
  ["hmm", ASKS],
  ["the thing from before", ASKS],
  ["blue", ASKS],
];

function check(result: Awaited<ReturnType<ReturnType<typeof project>["say"]>>, effect: Effect, text: string): void {
  expect(result.reply, text).not.toContain("Steering update recorded");
  if (effect.reply) expect(result.reply, text).toMatch(effect.reply);
  expect(result.paused, text).toBe(effect.halt === "paused");
  expect(result.stopped, text).toBe(effect.halt === "stopped");
  expect(result.edited, text).toEqual(effect.edited ?? []);
  expect(result.followUps, text).toEqual(effect.followUps ?? []);
  expect(result.added, text).toBe(effect.added ?? 0);
  expect(result.held, text).toEqual(effect.held ?? []);
}

describe("a message typed during a build, with no model to sort it", () => {
  it.each(TABLE)("%s", async (text, effect) => {
    check(await project().say(text), effect, text);
  });
});

describe("a message sorted by the model", () => {
  const model = (parsed: Record<string, unknown>) => project(() => parsed);

  it("changes the tasks the model names, whatever the words", async () => {
    check(await model({ kind: "change", targets: ["task-save", "task-nope"] }).say("nothing happens when I click it"), SAVE, "named");
  });

  it("adds a task when the model says no planned one covers the change", async () => {
    check(await model({ kind: "change", targets: [] }).say("the login page needs a logo"), { added: 1, reply: /No planned task covers that/ }, "none");
  });

  it("asks the model's one question, and changes nothing", async () => {
    check(await model({ kind: "unclear", question: "Which button do you mean?" }).say("the button"), { reply: /^Which button do you mean\? Nothing has changed yet\.$/ }, "asked");
  });

  it("never pauses on the model's own reading", async () => {
    check(await model({ kind: "control" }).say("maybe hold off on the styling"), ASKS, "control");
  });

  it("falls back to the words when the answer is unusable", async () => {
    check(await model({ nonsense: true }).say("please fix the save button"), SAVE, "fallback");
  });

  it("applies what the preview said, with one model call", async () => {
    let calls = 0;
    const p = project(() => ({ kind: "change", targets: (calls += 1) === 1 ? ["task-login"] : ["task-save"] }));
    const preview = await p.handler.previewChatMessage(p.runtime, "bigger text there");
    expect(preview.affectedTasks.map((task) => task.taskId)).toEqual(["task-login"]);
    check(await p.say("bigger text there"), { edited: ["task-login"] }, "preview");
    expect(calls).toBe(1);
  });
});

describe("a change that could mean many tasks", () => {
  it("takes back what was asked for by its words, and names the parts when it cannot tell", async () => {
    const { say, db, runtime } = project(() => ({ kind: "undo", targets: [] }));
    (runtime as { phase: string }).phase = "stopped";
    for (const [id, title, state] of [["task-steer-1", "Add due dates to tasks", "CODING"], ["task-steer-2", "Print view", "READY"]] as const) {
      db.writer.prepare("INSERT INTO nodes(id, kind, version, content_hash, title, text, fields, status, change_set, created_rev, updated_rev) VALUES (?, 'task', 1, 'h', ?, ?, '{}', 'active', 'c', 1, 1)").run([id, title, title]);
      db.writer.prepare("INSERT INTO task_runtime(task, feature, state, level, epoch, submission_pending, updated_rev) VALUES (?, ?, ?, 'L1', 1, 0, 1)").run([id, `F-${id}`, state]);
    }
    expect((await say("take that back")).reply).toMatch(/Which part should I take out: .*"Add due dates to tasks".*nothing has changed/);
    const result = await say("Forget about the due dates request");
    expect(result.reply).toContain('Taken out, so it will not be built: "Add due dates to tasks"');
    // Left out for good, and not a held task the build would wait for.
    expect([...readLeftOut(db)]).toEqual(["task-steer-1"]);
    expect(result.held).toEqual([]);
  });

  it("asks which one by name, without task ids", async () => {
    const p = project();
    for (const n of [1, 2, 3, 4]) {
      p.db.writer.prepare("INSERT INTO nodes(id, kind, version, content_hash, title, text, fields, status, change_set, created_rev, updated_rev) VALUES (?, 'task', 1, 'h', ?, '', '{}', 'active', 'c', 1, 1)").run([`task-w${String(n)}`, `Weekly report part ${String(n)}`]);
      p.db.writer.prepare("INSERT INTO task_runtime(task, feature, state, level, epoch, submission_pending, updated_rev) VALUES (?, 'F-w', 'READY', 'L1', 1, 0, 1)").run([`task-w${String(n)}`]);
    }
    const result = await p.say("change the weekly report");
    expect(result.reply).toContain('Which part do you mean: "Weekly report part 1"');
    expect(result.reply).not.toContain("task-w");
  });
});
