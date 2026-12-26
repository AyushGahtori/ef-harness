// covers: AREA-PLAN — five changes to a finished plan: what each one changes, what stays, and going back
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openProjectStateDb } from "@ef-harness/db";
import { describe, expect, it, vi } from "vitest";
import { answerQuestions, planEnd, planNow, projectDir, sendIdea, settled, snapshot, waitFor } from "./gate-steps.js";
import { bootRun, type GateRun } from "./scripted-host.js";
import { ASK, drifting, SHOP_IDEA, shopModel } from "./shop-model.js";

vi.setConfig({ testTimeout: 600_000, hookTimeout: 120_000 });

interface State {
  /** What a person reads of the product, by id: the items every later step is planned from. */
  readonly items: Readonly<Record<string, string>>;
  readonly tasks: Readonly<Record<string, string>>;
  readonly files: Readonly<Record<string, string>>;
  readonly notes: readonly string[];
  readonly changes: readonly string[];
}

function filesUnder(dir: string, prefix = ""): [string, string][] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const name = `${prefix}${entry.name}`;
    return entry.isDirectory() ? filesUnder(path.join(dir, entry.name), `${name}/`) : [[name, fs.readFileSync(path.join(dir, entry.name), "utf8")] as [string, string]];
  });
}

function stateFile(run: GateRun): string {
  const profile = path.join(path.dirname(run.workspaceDir), "profile");
  return path.join(profile, fs.readdirSync(profile, { recursive: true, encoding: "utf8" }).find((name) => /^projects[\\/]proj-[^\\/]+[\\/]state\.db$/.test(name))!);
}

function records(run: GateRun, sql: string): Record<string, unknown>[] {
  const db = new DatabaseSync(stateFile(run), { readOnly: true });
  try {
    return db.prepare(sql).all() as Record<string, unknown>[];
  } finally {
    db.close();
  }
}

/** Takes every task as built, through the daemon's own connection: a second one would read as a foreign writer. */
function markBuilt(run: GateRun): void {
  const projectId = path.basename(path.dirname(stateFile(run)));
  const db = openProjectStateDb({ rootDir: path.join(path.dirname(run.workspaceDir), "profile"), projectId });
  db.writer.run("UPDATE task_runtime SET state = 'ACCEPTED' WHERE task IN (SELECT id FROM nodes WHERE kind = 'task')");
}

async function state(run: GateRun): Promise<State> {
  const preview = (await snapshot(run)).planPreview;
  const rows = records(run, "SELECT id, kind, title, text FROM nodes WHERE status = 'active' AND kind IN ('spec_item', 'task', 'feature', 'check', 'contract', 'arch_node')");
  return {
    items: Object.fromEntries(rows.filter((row) => /^(?:CAP|RULE|ACTOR|LIFE|QUAL)-/.test(String(row.id))).map((row) => [String(row.id), String(row.text)])),
    tasks: Object.fromEntries((await planNow(run)).plan.tasks.map((task: { taskId: string; title: string }) => [task.taskId, task.title])),
    files: Object.fromEntries([...filesUnder(path.join(projectDir(run), ".ef-harness", "plans")), ...rows.map((row) => [`record:${String(row.id)}`, `${String(row.id)} ${String(row.title)} ${String(row.text)}`] as const)]),
    notes: preview.reviewNotes ?? [],
    changes: preview.product.changes ?? [],
  };
}

/** Sends a change and waits for the plan made with it. Returns the number of model calls it took, by stage. */
async function change(run: GateRun, words: string): Promise<Record<string, number>> {
  const from = run.requests.length;
  await run.call("chat.send", { text: words });
  const since = () => run.requests.slice(from);
  await waitFor("the new plan", 240_000, async () => (since().some((item) => item.text.includes("task-walk@1")) && (await planNow(run)).plan.status === "ready" ? true : undefined));
  expect((await planEnd(run)).available).toBe(true);
  await settled(run);
  await new Promise((resolve) => setTimeout(resolve, 500));
  const calls: Record<string, number> = {};
  for (const item of since()) calls[item.role] = (calls[item.role] ?? 0) + 1;
  return calls;
}

async function goBack(run: GateRun): Promise<void> {
  const versions = ((await run.call("backups.list")) as { versions: { id: string; description: string }[] }).versions;
  await run.call("backups.restore", { id: versions.find((item) => item.description.startsWith("Before a plan change"))!.id });
}

/** What of `before` differs or is gone in `after`, of the ids that the change does not concern. */
const moved = (before: Readonly<Record<string, string>>, after: Readonly<Record<string, string>>, concerned: RegExp): string[] =>
  Object.keys(before).filter((id) => !concerned.test(id) && before[id] !== after[id]);

interface Case {
  readonly key: keyof typeof ASK;
  /** The product items the change is about. */
  readonly concerns: RegExp;
  readonly says: readonly string[];
  /** Nothing of this is left in a task, check, screen, contract, risk or plan file. */
  readonly gone?: RegExp;
}

const KEPT = "Nothing you entered is deleted, also not for what is taken out.";

const CASES: readonly Case[] = [
  { key: "add", concerns: /opening-hours|^ACTOR-customer$/, says: ["New: See opening hours", "Stays: See breads and cakes; Order for pickup; Mark orders ready; Post news"] },
  { key: "remove", concerns: /post-news|news-short|^ACTOR-owner$/, says: ['Taken out: Post news; the rule "A news note is at most 200 letters"', "Stays: See breads and cakes; Order for pickup; Mark orders ready", KEPT], gone: /post-news|news-short|news_note|F-News|news part/i },
  { key: "rename", concerns: /mark-ready/, says: ["Changed: Pickup list (was Mark orders ready)", "Stays: See breads and cakes; Order for pickup; Post news"] },
  { key: "turn", concerns: /sign-in|place-order|^ACTOR-customer$|QUAL-/, says: ["New: Sign in", "Changed: Order for pickup; the customer now signs in", "Stays: See breads and cakes; Mark orders ready; Post news"] },
  { key: "later", concerns: /mark-ready|^ACTOR-owner$/, says: ["Taken out: Mark orders ready (now for later)", "Stays: See breads and cakes; Order for pickup; Post news", KEPT] },
];

describe.each([
  ["a model that changes only what was asked", undefined],
  ["a model that rewrites other things too", drifting],
] as const)("five changes to a finished plan, with %s", (_name, drift) => {
  it("changes only what each one concerns, says it in plain words, and goes back exactly", async () => {
    const run = { ...(await bootRun({ answer: shopModel(drift ? { drift } : {}).answer })), idea: SHOP_IDEA };
    try {
      await sendIdea(run);
      await answerQuestions(run);
      expect((await planEnd(run, 240_000)).available).toBe(true);
      await settled(run);
      const base = await state(run);
      expect(base.changes).toEqual([]);
      for (const item of CASES) {
        const calls = await change(run, ASK[item.key]);
        const after = await state(run);
        const what = `${item.key} ${JSON.stringify(calls)}`;
        if (process.env.EF_SHOW_CALLS) process.stdout.write(`${what}\n`);
        expect(moved(base.items, after.items, item.concerns), what).toEqual([]);
        expect(Object.keys(after.items).filter((id) => !(id in base.items) && !item.concerns.test(id)), what).toEqual([]);
        expect(after.changes, what).toEqual(item.says);
        expect(after.notes.filter((note) => !base.notes.includes(note)), what).toEqual([]);
        if (item.gone) {
          // The owner's own request and the list of what they decided keep the words; nothing that is built does.
          const left = Object.entries(after.files).filter(([name, text]) => !/^(?:DECISIONS|PRODUCT)\.md$/.test(name) && item.gone!.test(text.replace(ASK[item.key], "")));
          expect(left.map(([name]) => name), what).toEqual([]);
        }
        // Each feature planned again is also walked once before its task texts are written.
        expect(calls["architect"], what).toBeLessThanOrEqual(12 + (calls["featurePlanner"] ?? 0));
        expect(calls["featurePlanner"], what).toBeLessThanOrEqual(3);

        await goBack(run);
        const back = await state(run);
        expect(back.items, what).toEqual(base.items);
        expect(back.tasks, what).toEqual(base.tasks);
        expect(Object.keys(back.files).sort(), what).toEqual(Object.keys(base.files).sort());
      }
    } finally {
      await run.close();
    }
  });
});

it("does not open built work again when something is added", async () => {
  const run = { ...(await bootRun({ answer: shopModel().answer })), idea: SHOP_IDEA };
  try {
    await sendIdea(run);
    await answerQuestions(run);
    expect((await planEnd(run, 240_000)).available).toBe(true);
    await settled(run);
    markBuilt(run);
    await change(run, ASK.add);
    const open = records(run, "SELECT task FROM task_runtime WHERE state = 'READY'").map((row) => String(row.task));
    expect(open).toContain("task-hours-work");
    expect(open.filter((task) => task === "task-orders-work" || task === "task-products-work")).toEqual([]);
  } finally {
    await run.close();
  }
});
