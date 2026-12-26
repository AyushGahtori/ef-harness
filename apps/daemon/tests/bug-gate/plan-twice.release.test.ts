// covers: AREA-PLAN — a plan that is walked, repaired and made again keeps the repair, grows nothing and pays for no
// unchanged task
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { ModelGateway } from "../../src/models/model-gateway.js";
import { PlanningStage } from "../../src/pipeline/planning-stage.js";
import { answerQuestions, planEnd, projectDir, sendIdea, settled } from "./gate-steps.js";
import { replanModel } from "./replan-model.js";
import { bootRun, type GateRun, type ModelRequest } from "./scripted-host.js";

vi.setConfig({ testTimeout: 400_000, hookTimeout: 120_000 });

const REPAIRED = "Add the alpha step standup1 and answer REPAIRED-BY-WALK";

interface Packet {
  readonly id: string;
  readonly writeScope: readonly string[];
  readonly exports: readonly string[];
}

/** The task a request asks to have written. */
const packetOf = (request: ModelRequest): Packet =>
  (JSON.parse(/Write task-detail@1 for this task\.\n(\{.*\})/.exec(request.text)![1]!) as { task: Packet }).task;

/** A full task text made from the task's own facts. */
const detailOf = (task: Packet) => ({
  scope_steps: [1, 2, 3, 4, 5].map((n) => ({
    title: `Part ${String(n)} of ${task.id}`,
    file: task.writeScope[(n - 1) % task.writeScope.length],
    detail: `Write part ${String(n)} of ${task.id} so that it returns its own input with its name in front.`,
  })),
  edge_cases: [1, 2, 3, 4].map((n) => ({ case: `empty input number ${String(n)}`, handling: "Return the name followed by nothing." })),
  invariants: [1, 2, 3].map((n) => ({ name: `Rule ${String(n)}`, rule: `The result of part ${String(n)} starts with the name.`, source_id: "arch:topology" })),
  exports: task.exports.map((name) => ({ name, kind: "function", signature: `${name}(value: string): string` })),
  handoff_to: [],
  acceptance: "Calling it returns the name, a colon and the input.",
});

/** The scripted model with two features: it writes every task, and its walk stops one task of the first until repaired. */
function host() {
  const model = replanModel();
  model.state.shape = { features: ["alpha", "beta"] };
  const seen = { written: [] as string[], blocked: "", repairs: 0 };
  const answer = (request: ModelRequest) => {
    const t = request.text;
    if (request.role === "taskAuthor") {
      const task = packetOf(request);
      seen.written.push(task.id);
      return { text: JSON.stringify(detailOf(task)) };
    }
    // Only the walk through the written tasks: the one before the task texts finds nothing here.
    if (t.includes("You are task-walk@1") && !/"texts_written":\s*false\}\s*<\/data>/.test(t) && seen.blocked === "" && t.includes("F-Alpha")) {
      const walk = JSON.parse(/<data source="walk">\n([\s\S]*?)\n<\/data>/.exec(t)![1]!.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&")) as { tasks: { id: string }[]; cases: { case: string }[] };
      seen.blocked = walk.tasks.find((task) => task.id.includes("standup"))!.id;
      return { text: JSON.stringify({ findings: [{ case: walk.cases[0]!.case, step: "s", section: seen.blocked, problem: "broken", change: "fix", severity: "blocks" }] }) };
    }
    if (t.includes("You are repairing a finished feature plan")) {
      seen.repairs += 1;
      return { text: JSON.stringify({ addTasks: [], changeTasks: [{ id: seen.blocked, goal: REPAIRED }], removeTaskIds: [], reasons: ["x"] }) };
    }
    return model.answer(request);
  };
  return { seen, answer };
}

/** How long each task's file in the plan is, and what the repaired one says. */
function planFiles(run: GateRun, blocked: string): { sizes: Record<string, number>; repaired: boolean } {
  const dir = path.join(projectDir(run), ".ef-harness", "plans", "tasks");
  const texts = fs.readdirSync(dir).map((name) => [name.replace(/^\d+-/, ""), fs.readFileSync(path.join(dir, name), "utf8")] as const);
  return {
    sizes: Object.fromEntries(texts.map(([name, text]) => [name, text.length])),
    repaired: texts.some(([name, text]) => name.includes(blocked) && text.includes("REPAIRED-BY-WALK")),
  };
}

/** The task nodes of the project: what a build takes its tasks from. */
function taskNodes(run: GateRun): string[] {
  const profile = path.join(path.dirname(run.workspaceDir), "profile", "projects");
  const project = fs.readdirSync(profile).find((name) => name.startsWith("proj-"))!;
  const db = new DatabaseSync(path.join(profile, project, "state.db"), { readOnly: true });
  try {
    return db.prepare("SELECT id FROM nodes WHERE kind = 'task' AND status = 'active'").all().map((row) => String(row["id"]));
  } finally {
    db.close();
  }
}

describe("a plan made twice", () => {
  it("keeps the walk's repair, grows no brief and writes no unchanged task again", async () => {
    const { seen, answer } = host();
    const run = await bootRun({ answer });
    // Every planning run that writes a plan: what it was asked, and the plan files as they were when it began.
    const real: { stage: PlanningStage; input: Parameters<PlanningStage["run"]>[0]; before: ReturnType<typeof planFiles> | null }[] = [];
    const plan = PlanningStage.prototype.run;
    const runs = vi.spyOn(PlanningStage.prototype, "run").mockImplementation(function (this: PlanningStage, input) {
      if (!input.checkOnly) real.push({ stage: this, input, before: real.length > 0 ? planFiles(run, seen.blocked) : null });
      return plan.call(this, input);
    });
    try {
      await sendIdea(run);
      await answerQuestions(run);
      const planned = await planEnd(run, 240_000);
      expect(planned, planned.error ?? "").toMatchObject({ available: true });
      await settled(run);

      // Planned, walked, repaired and planned again.
      expect(seen.repairs).toBe(1);
      expect(real).toHaveLength(2);
      const first = real[1]!.before!;
      const second = planFiles(run, seen.blocked);
      expect(second.repaired).toBe(true);
      const ids = [...new Set(seen.written)];
      expect(ids.length).toBeGreaterThanOrEqual(4);
      expect(seen.written.filter((id) => id !== seen.blocked)).toHaveLength(ids.length - 1);
      const others = (files: typeof first) => Object.fromEntries(Object.entries(files.sizes).filter(([name]) => !name.includes(seen.blocked)));
      expect(others(second)).toEqual(others(first));

      // Once more with the same facts.
      const written = seen.written.length;
      const again = await plan.call(real[1]!.stage, real[1]!.input);
      expect(again.ok, again.ok ? "" : again.message).toBe(true);
      expect(seen.written.slice(written)).toEqual([]);
      expect(planFiles(run, seen.blocked)).toEqual(second);
    } finally {
      runs.mockRestore();
      await run.close();
    }
  });
});

describe("a plan with no model connected for the task texts", () => {
  it("says so in one line and still has the last wiring task", async () => {
    const key = vi.spyOn(ModelGateway.prototype, "probeSavedProviderKey").mockRejectedValue(new Error("No enabled provider key is configured."));
    const { seen, answer } = host();
    const run = await bootRun({ answer });
    try {
      await sendIdea(run);
      await answerQuestions(run);
      expect((await planEnd(run, 240_000)).available).toBe(true);
      await settled(run);
      expect(seen.written).toEqual([]);
      expect(JSON.stringify(run.events)).toContain("No model is connected, so each task has the short built-in text.");
      expect(taskNodes(run)).toContain("FI-APP");
    } finally {
      key.mockRestore();
      await run.close();
    }
  });
});
