// covers: a project planned twice — the plan changes after the first setup and before any feature landed, and the app
// is then built to the end with exactly the new plan's features
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { answerQuestions, approveAndStart, buildEnd, git, planEnd, planNow, projectDir, sendIdea, settled, snapshot, waitFor } from "./gate-steps.js";
import { featureId, replanModel, SECOND } from "./replan-model.js";
import { bootRun, type GateRun } from "./scripted-host.js";

vi.setConfig({ testTimeout: 1_200_000, hookTimeout: 120_000 });

/** Starts the build, waits for the first task after the first setup, and stops it with nothing finished. */
async function setUpOnly(run: GateRun): Promise<void> {
  const from = run.events.length;
  await approveAndStart(run);
  await waitFor("a task after the first setup", 300_000, async () => (run.events.slice(from).some((event) => event.type === "build.task_started") ? true : undefined));
  await run.call("build.stop", {}, `stop-${String(Date.now())}`);
  await waitFor("the stopped run", 180_000, async () => (run.events.slice(from).some((event) => ["build.completed", "build.paused", "build.failed"].includes(event.type)) ? true : undefined));
  await settled(run);
}

const planTasks = async (run: GateRun): Promise<{ taskId: string; featureId: string }[]> => (await planNow(run)).plan.tasks;

/** Changes one answer, the way the override of a chosen answer does, then asks for the plan again. */
async function planAgain(run: GateRun, slug: string): Promise<void> {
  await run.call("discovery.answer", { questionId: "audit.history", freeText: "Keep a history of every change." }, `change-${String(Date.now())}`);
  await run.call("plan.retry", { wait: false }, `replan-${String(Date.now())}`);
  await waitFor("the new plan", 120_000, async () => ((await planTasks(run)).some((task) => task.featureId === featureId(slug)) ? true : undefined)).catch((error: Error) => {
    throw new Error(`${error.message} ${run.events.filter((event) => /pipeline\.(failed|reopen|stage)/.test(event.type)).map((event) => `\n${event.type} ${JSON.stringify(event.payload).slice(0, 400)}`).slice(-8).join("")}`);
  });
  expect((await planEnd(run)).available).toBe(true);
  await settled(run);
}

/** Every file under a folder, without what is installed or git's own. */
function filesUnder(dir: string, prefix = ""): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === ".git" || entry.name === "node_modules") return [];
    const name = `${prefix}${entry.name}`;
    return entry.isDirectory() ? filesUnder(path.join(dir, entry.name), `${name}/`) : [name];
  });
}

const branchFiles = (run: GateRun): string[] => git(projectDir(run), "ls-tree", "-r", "--name-only", "harness/integration").split("\n").filter(Boolean);
const branchFile = (run: GateRun, file: string): string => git(projectDir(run), "show", `harness/integration:${file}`);

const landedSince = (run: GateRun, from: number): string[] =>
  [...new Set(run.events.slice(from).filter((event) => event.type === "build.feature_landed").map((event) => String(event.payload.featureId)))].sort();

/** The records of the project, read from its state database. */
function records(run: GateRun, sql: string): Record<string, unknown>[] {
  const profile = path.join(path.dirname(run.workspaceDir), "profile");
  const file = filesUnder(profile).find((name) => /^projects\/proj-[^/]+\/state\.db$/.test(name))!;
  const db = new DatabaseSync(path.join(profile, file), { readOnly: true });
  try {
    return db.prepare(sql).all() as Record<string, unknown>[];
  } finally {
    db.close();
  }
}

const DROPPED = /beta|gamma/i;

/** Nothing of the dropped features is left, and what there is belongs to the new plan. */
function expectOnlySecondPlan(run: GateRun): void {
  const files = branchFiles(run);
  expect(files.filter((file) => /^features\/[^/]+\/journey\.test\.mjs$/.test(file)).sort()).toEqual(SECOND.features.map((slug) => `features/${featureId(slug)}/journey.test.mjs`).sort());
  for (const file of ["db/schema.sql", "db/migrations/0001_up.sql"]) {
    const sql = branchFile(run, file);
    for (const slug of SECOND.features) expect(sql).toContain(`${slug}_notes`);
    expect(sql).not.toMatch(DROPPED);
  }
  expect(branchFile(run, "src/db/database.ts")).toContain("getDatabase");
  expect(files).toContain("src/http/router.ts");
  expect(files.filter((file) => DROPPED.test(file))).toEqual([]);
  expect(filesUnder(projectDir(run)).filter((file) => DROPPED.test(file))).toEqual([]);
  const active = records(run, "SELECT id, kind FROM nodes WHERE status = 'active' AND kind IN ('task', 'check', 'feature')");
  expect(active.filter((node) => DROPPED.test(String(node.id)))).toEqual([]);
  expect(records(run, "SELECT task, state FROM task_runtime WHERE state = 'READY'")).toEqual([]);
}

describe("a project planned twice", () => {
  it("builds the changed plan to completed, with nothing of the dropped features left", async () => {
    const model = replanModel();
    const run = await bootRun({ answer: model.answer });
    try {
      await sendIdea(run);
      await answerQuestions(run);
      const planned = await planEnd(run);
      expect(planned.available, `${planned.status}: ${planned.error ?? ""} ${run.events.filter((event) => /fail|reject|warn|pipeline/.test(event.type)).map((event) => `\n${event.type} ${JSON.stringify(event.payload).slice(0, 600)}`).slice(-12).join("")}`).toBe(true);
      await settled(run);
      model.state.silentWorkers = true;
      await setUpOnly(run);
      expect(branchFile(run, "db/schema.sql")).toContain("beta_notes");

      model.state.shape = SECOND;
      model.state.silentWorkers = false;
      await planAgain(run, "delta");
      const from = run.events.length;
      await approveAndStart(run);
      const built = await buildEnd(run, from, 800_000);
      expect(built.status, built.detail + run.events.slice(from).filter((event) => /merge|land|journey|refused|check_executed/.test(event.type) && JSON.stringify(event.payload).includes("Delta")).map((event) => `\n${event.type} ${JSON.stringify(event.payload).slice(0, 900)}`).join("")).toBe("completed");
      await settled(run);
      // The last wiring task lands under the foundation.
      expect(landedSince(run, from)).toEqual([...SECOND.features.map(featureId).sort(), "phase0-foundation"]);
      expectOnlySecondPlan(run);
    } finally {
      await run.close();
    }
  });

  it("leaves out only what depends on a failing task, and finishes in a second build without redoing accepted work", async () => {
    let broken: string | null = "standup2";
    const model = replanModel({ fail: () => broken });
    const run = await bootRun({ answer: model.answer });
    try {
      await sendIdea(run);
      await answerQuestions(run);
      expect((await planEnd(run)).available).toBe(true);
      await settled(run);
      let from = run.events.length;
      await approveAndStart(run);
      const first = await buildEnd(run, from, 800_000);
      expect(first.status, first.detail).toBe("failed");
      await settled(run);
      // alpha lands; gamma depends on beta, whose task failed.
      expect(landedSince(run, from)).toEqual(["F-Alpha"]);
      const waiting = run.events.slice(from).filter((event) => event.type === "build.feature_refused" && event.payload.reason === "waits_for_feature");
      const blocked = run.events.slice(from).filter((event) => event.type === "build.task_blocked");
      expect(waiting.length + blocked.length, run.events.slice(from).filter((event) => /gamma/i.test(JSON.stringify(event.payload)) && /^build\./.test(event.type)).map((event) => `\n${event.type} ${JSON.stringify(event.payload).slice(0, 500)}`).join("")).toBeGreaterThan(0);
      expect(run.events.slice(from).map((event) => event.type)).not.toContain("build.wiring_started");
      const accepted = records(run, "SELECT task FROM task_runtime WHERE state IN ('ACCEPTED', 'MERGED_TO_FEATURE')").map((row) => String(row.task));

      broken = null;
      from = run.events.length;
      await approveAndStart(run);
      const second = await buildEnd(run, from, 800_000);
      expect(second.status, second.detail).toBe("completed");
      const again = run.events.slice(from).filter((event) => event.type === "build.task_started").map((event) => String(event.payload.taskId));
      expect(again.filter((id) => accepted.includes(id))).toEqual([]);
    } finally {
      await run.close();
    }
  });
});
