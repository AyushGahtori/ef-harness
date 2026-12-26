// covers: a feature that is taken out of a built app — build, change the plan, build again: its files, addresses, page
// and menu entry are gone, the rest works, nothing you entered is deleted, and restoring brings it back
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { answerQuestions, approveAndStart, buildEnd, expectOwnFileKept, git, planEnd, planNow, projectDir, sendIdea, settled, snapshot, waitFor } from "./gate-steps.js";
import { PARTS, pagesModel } from "./pages-model.js";
import { bootRun, type GateRun } from "./scripted-host.js";
import { ASK, SHOP_IDEA } from "./shop-model.js";

vi.setConfig({ testTimeout: 1_200_000, hookTimeout: 120_000 });

const branchFiles = (run: GateRun): string[] => git(projectDir(run), "ls-tree", "-r", "--name-only", "harness/integration").split("\n").filter(Boolean);
const branchFile = (run: GateRun, file: string): string => git(projectDir(run), "show", `harness/integration:${file}`);

async function build(run: GateRun): Promise<number> {
  const from = run.events.length;
  await approveAndStart(run);
  const end = await buildEnd(run, from, 800_000);
  expect(end.status, end.detail + run.events.slice(from).filter((event) => /fail|refus|reject|takeOut/.test(`${event.type}${JSON.stringify(event.payload).slice(0, 200)}`)).map((event) => `\n${event.type} ${JSON.stringify(event.payload).slice(0, 600)}`).join("")).toBe("completed");
  await settled(run);
  return from;
}

/** Starts the finished app's own server file and asks it what it has, the way a browser would. */
function asked(run: GateRun): { addresses: Record<string, number>; pages: Record<string, string>; menu: string[] } {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "ef-taken-"));
  try {
    execFileSync("git", ["-C", projectDir(run), "worktree", "add", "--detach", "-q", path.join(folder, "app"), "harness/integration"]);
    const script = path.join(folder, "ask.mjs");
    fs.writeFileSync(
      script,
      `const app = await import("./app/src/server.ts");
const addresses = {};
for (const part of ${JSON.stringify(PARTS)}) addresses[part] = (await app.handle(new Request("http://localhost/api/" + part))).status;
const pages = Object.fromEntries(Object.entries(app.pages).map(([at, draw]) => [at, draw()]));
console.log(JSON.stringify({ addresses, pages, menu: app.menu.map((item) => item.href) }));
`,
    );
    return JSON.parse(execFileSync(process.execPath, ["--experimental-strip-types", "--no-warnings", script], { encoding: "utf8" })) as ReturnType<typeof asked>;
  } finally {
    git(projectDir(run), "worktree", "remove", "--force", path.join(folder, "app"));
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

/** The answer changes after the build, and the plan is made again with it. */
async function takeOutTheNews(run: GateRun): Promise<void> {
  await run.call("discovery.answer", { questionId: "audit.history", freeText: ASK.remove }, "change-1");
  await run.call("plan.retry", { wait: false }, "replan-1");
  await waitFor("the plan without news", 120_000, async () => {
    const tasks = (await planNow(run)).plan.tasks as { featureId: string }[];
    return tasks.length > 0 && !tasks.some((task) => task.featureId === "F-News") && (await planEnd(run)).available ? true : undefined;
  });
  await settled(run);
}

async function builtShop(shared: boolean): Promise<{ run: GateRun; model: ReturnType<typeof pagesModel> }> {
  const model = pagesModel({ shared });
  const run = { ...(await bootRun({ answer: model.answer })), idea: SHOP_IDEA };
  await sendIdea(run);
  await answerQuestions(run);
  expect((await planEnd(run, 240_000)).available).toBe(true);
  await settled(run);
  await build(run);
  return { run, model };
}

const NEWS_FILES = ["src/news/index.ts", "src/news/page.ts", "src/news/work.ts", "tests/news/task-news-work.test.ts"];

function expectNoNews(run: GateRun): void {
  const files = branchFiles(run);
  expect(files.filter((file) => /(?:^|\/)news\/|F-News\/journey/.test(file))).toEqual([]);
  expect(branchFile(run, "src/server.ts")).not.toMatch(/news/i);
  const app = asked(run);
  expect(app.addresses).toEqual({ counter: 200, news: 404, orders: 200, products: 200 });
  expect(Object.keys(app.pages).sort()).toEqual(["/counter", "/orders", "/products"]);
  expect(app.pages["/counter"]).toBe("<h1>Counter</h1>counterWork:today");
  // No dead link: every entry of the menu is a page.
  expect(app.menu.filter((href) => app.pages[href] === undefined)).toEqual([]);
  // What was typed into it stays: its table is not touched.
  expect(branchFile(run, "db/schema.sql")).toContain("news_notes");
}

describe("a feature taken out of a built app", () => {
  it("is removed by EF's own code where whole lines point at it, without a model, and restoring brings it back", async () => {
    const { run, model } = await builtShop(false);
    try {
      for (const file of NEWS_FILES) expect(branchFiles(run)).toContain(file);
      expect(asked(run).addresses.news).toBe(200);
      expect(asked(run).menu).toContain("/news");

      await takeOutTheNews(run);
      expect(JSON.stringify((await snapshot(run)).planPreview.product.changes)).toContain("Nothing you entered is deleted");
      await build(run);
      expect(model.state.takeOutJobs).toBe(0);
      expectNoNews(run);
      expectOwnFileKept(run);

      // Undo: the state from before that build has the news again, code and records.
      const listed = (await run.call("backups.list")) as { versions: { id: string; description: string }[] };
      const before = listed.versions.find((version) => version.description.startsWith("Before the build"))!;
      await waitFor("the restore", 60_000, async () => ((await run.call("backups.restore", { id: before.id }).catch(() => undefined)) as { restored?: string } | undefined)?.restored);
      for (const file of NEWS_FILES) expect(branchFiles(run)).toContain(file);
      expect(asked(run).addresses.news).toBe(200);
      expect(asked(run).menu).toContain("/news");
    } finally {
      await run.close();
    }
  });

  it("hands the job to the AI where another part shows it, and keeps the result only when nothing points at it", async () => {
    const { run, model } = await builtShop(true);
    try {
      expect(asked(run).pages["/counter"]).toContain("<h1>News</h1>");
      await takeOutTheNews(run);
      await build(run);
      expect(model.state.takeOutJobs).toBe(1);
      expectNoNews(run);
    } finally {
      await run.close();
    }
  });
});
