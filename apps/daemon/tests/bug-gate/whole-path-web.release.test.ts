// covers: bug gate (backend plan, section 14) — the whole path for an app with screens: idea, questions, planning,
// approval, building, then the finished app is started and clicked through in a real browser (Edge or Chrome, as EF
// finds it). The model and the package registry are stand-ins on this computer; nothing leaves it.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { answerQuestions, approveAndStart, buildEnd, expectOwnFileKept, expectPlain, git, planEnd, planNow, projectDir, sendIdea, settled, sleep, snapshot, waitFor } from "./gate-steps.js";
import { bootRun, type GateRun } from "./scripted-host.js";
import { CHANGE_ASKED, FEATURE_ASKED, PLAIN_IDEA, WEB_IDEA, webModel } from "./web-model.js";
import { startRegistry } from "./web-registry.js";

// Every checkout installs its packages, so a build takes minutes on a small computer.
vi.setConfig({ testTimeout: 3_600_000, hookTimeout: 120_000 });

/** The build.completed payload the whole-path tests read: the behaviour checks by feature, and the final audit. */
interface BuildCompletedPayload {
  [field: string]: unknown;
  readonly behaviour: {
    readonly tested: readonly { readonly featureId: string }[];
    readonly failed: readonly { readonly featureId: string; readonly detail?: string }[];
    readonly notTested: readonly unknown[];
  };
  readonly finalAudit: {
    readonly ran: boolean;
    readonly passed: boolean;
    readonly reason: string;
    readonly notChecked?: readonly string[];
    readonly layerB: unknown;
    readonly routesChecked: number;
    readonly screenshots: readonly { readonly ok: boolean; readonly path: string }[];
  };
}

let registry: Awaited<ReturnType<typeof startRegistry>>;
beforeAll(async () => {
  registry = await startRegistry();
});
afterAll(async () => {
  await registry?.close();
});

interface Running {
  readonly pid: number;
  readonly parent: number;
  readonly command: string;
}

/** Every process on the computer, with the command that started it. */
function processes(): Running[] {
  if (process.platform !== "win32") return posixProcesses();
  const listed = execFileSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,CommandLine | ConvertTo-Json -Compress"],
    { encoding: "utf8", windowsHide: true, maxBuffer: 32 * 1024 * 1024 },
  );
  return (JSON.parse(listed) as { ProcessId: number; ParentProcessId: number; CommandLine: string | null }[]).map((row) => ({
    pid: row.ProcessId,
    parent: row.ParentProcessId,
    command: row.CommandLine ?? "",
  }));
}

/** The same list on Linux, read from /proc. A process that ends while it is read is left out. */
function posixProcesses(): Running[] {
  const found: Running[] = [];
  for (const name of fs.readdirSync("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const stat = fs.readFileSync(`/proc/${name}/stat`, "utf8");
      const [state, parent] = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      // A process that has ended and only waits to be collected is not left running.
      if (state === "Z") continue;
      found.push({ pid: Number(name), parent: Number(parent), command: fs.readFileSync(`/proc/${name}/cmdline`, "utf8").replaceAll("\0", " ") });
    } catch {
      continue;
    }
  }
  return found;
}

/** What this test started (directly or not), or what still names the run's folder. */
function startedByUs(root: string): Running[] {
  const all = processes();
  const ours = new Set([process.pid]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const item of all) if (ours.has(item.parent) && !ours.has(item.pid)) grew = ours.add(item.pid) !== undefined;
  }
  return all.filter((item) => item.pid !== process.pid && (ours.has(item.pid) || item.command.includes(path.basename(root))))
    // The test runner's own compiler, the listing just taken, and the two Windows helpers this process shares between
    // projects (secrets and the sandbox): they end when it does.
    .filter((item) => !/esbuild(\.exe)?["\s]|Get-CimInstance Win32_Process|conhost\.exe|ef-harness-vault-bridge-|ef-harness-governor-telemetry|tier-c-broker\.ps1/i.test(item.command));
}

/** After closing, nothing the run started is left. */
async function expectNoProcessLeft(root: string): Promise<void> {
  let left = startedByUs(root);
  for (let attempt = 0; attempt < 30 && left.length > 0; attempt += 1) {
    await sleep(500);
    left = startedByUs(root);
  }
  expect(left.map((item) => `${String(item.pid)} ${item.command.slice(0, 200)}`)).toEqual([]);
}

async function webRun(model: ReturnType<typeof webModel>, idea = WEB_IDEA): Promise<GateRun> {
  return { ...(await bootRun({ answer: model.answer })), idea };
}

/** Idea, questions and plan. Returns the number of answers. */
async function planApp(run: GateRun): Promise<number> {
  const sent = await sendIdea(run);
  expect(sent.error).toBeUndefined();
  await answerQuestions(run);
  const planned = await planEnd(run);
  expect(planned, `${planned.error ?? ""}${trail(run, 0)}\n${JSON.stringify((await planNow(run)).plan).slice(0, 2000)}`).toMatchObject({ available: true });
  return settled(run);
}

/** What happened in a build, short enough to read in a failed assertion. */
const trail = (run: GateRun, from: number): string =>
  run.events
    .slice(from)
    .filter((event) => /journey|audit|repair|refused|failed|install|landed|rejected|wiring|completed|paused|pipeline/.test(event.type))
    .map((event) => `\n${event.type} ${JSON.stringify(event.payload).slice(0, event.type === "build.completed" ? 2500 : 400)}`)
    .join("");

/** The default Start: the app's packages may be installed. Waits for the run to end. */
async function build(run: GateRun, ms = 1_500_000) {
  const from = run.events.length;
  await approveAndStart(run, "install allow-internet");
  const end = await buildEnd(run, from, ms);
  const result = run.events.slice(from).filter((event) => event.type === "build.completed").at(-1)?.payload as BuildCompletedPayload;
  return { from, end, result, trail: trail(run, from) };
}

/** "Completed" means the finished app was started, opened in a browser and used. */
function expectStartedAndClickedThrough(built: Awaited<ReturnType<typeof build>>): void {
  expect(built.end.status, built.trail).toBe("completed");
  const audit = built.result.finalAudit;
  expect(audit.ran, audit.reason).toBe(true);
  expect(audit.passed, built.trail).toBe(true);
  // Every check ran. What may be listed is a behaviour the stand-in's short journeys do not prove ("that editing works
  // in ..."), which EF says out loud rather than count as working.
  expect((audit.notChecked ?? []).filter((item: string) => !/^that .+ in "|^and \d+ more like these$/.test(item))).toEqual([]);
  expect(audit.layerB, built.trail).toMatchObject({ ran: true, skipped: false, reason: "all routes clean" });
  expect(audit.routesChecked).toBeGreaterThan(0);
  expect(audit.screenshots.length).toBeGreaterThan(0);
  for (const shot of audit.screenshots) {
    expect(shot.ok, shot.path).toBe(true);
    expect(fs.statSync(shot.path).size).toBeGreaterThan(1000);
  }
  expect(built.result.behaviour.failed, built.trail).toEqual([]);
  expect(built.result.behaviour.notTested, built.trail).toEqual([]);
  expect(built.result.behaviour.tested.map((feature) => feature.featureId).sort()).toEqual(["F-Add", "F-Delete"]);
}

const finishedFile = (run: GateRun, file: string): string => git(projectDir(run), "show", `harness/integration:${file}`);

describe("the whole path for an app with screens", () => {
  it("starts the finished web app and clicks through every feature", async () => {
    const model = webModel();
    let run = await webRun(model);
    const root = path.dirname(run.workspaceDir);
    try {
      const answers = await planApp(run);
      const built = await build(run);
      expectStartedAndClickedThrough(built);
      expect(registry.asked.length).toBeGreaterThan(0);
      for (const file of ["src/add/Todos.tsx", "src/add/list.ts", "src/delete/remove.ts", "src/delete/DeleteControls.tsx"]) expect(finishedFile(run, file).length).toBeGreaterThan(0);
      expect(finishedFile(run, "src/App.tsx")).toContain("<Todos RowAction={DeleteButton} Footer={DeleteAll} />");
      expect(finishedFile(run, "src/delete/DeleteControls.tsx")).toContain("setItems(removeItem(items, item))");
      expectOwnFileKept(run);

      run = await run.reopen();
      await run.call("project.open", { workspaceDir: projectDir(run) });
      expect((await snapshot(run)).project.phase).toBe("complete");
      expect(await settled(run)).toBe(answers);
      expectOwnFileKept(run);
    } finally {
      await run.close();
    }
    await expectNoProcessLeft(root);
  });

  it("does the same for a page of plain HTML and JavaScript, then takes a small change and one more feature", async () => {
    let run = await webRun(webModel(undefined, true), PLAIN_IDEA);
    const root = path.dirname(run.workspaceDir);
    try {
      const answers = await planApp(run);
      expectStartedAndClickedThrough(await build(run));
      expect(finishedFile(run, "index.html")).toContain("/src/main.js");
      expect(finishedFile(run, "src/main.js")).toContain("deleteButton, deleteAll");
      expectOwnFileKept(run);

      // Asked afterwards: a small fix, kept with a yes, and then one more feature.
      const say = async (text: string): Promise<string> => String(((await run.call("chat.send", { text })) as { reply?: string }).reply ?? "");
      const offered = await say(CHANGE_ASKED);
      expect(offered).toContain("Say yes to keep it");
      const kept = await say("yes");
      const added = await say(FEATURE_ASKED);
      expect(added, kept).toContain("Press Start build");
      const second = await build(run);
      expect(second.end.status, `${kept}\n${second.trail}`).toBe("completed");
      expect(second.result.finalAudit.passed, second.trail).toBe(true);
      expect(second.result.finalAudit.layerB, second.trail).toMatchObject({ ran: true, reason: "all routes clean" });
      expect(second.result.behaviour.failed, second.trail).toEqual([]);
      expect(second.result.behaviour.tested.map((feature) => feature.featureId).sort()).toEqual(["F-Add", "F-Delete"]);
      expect(`${finishedFile(run, "src/add/words.js")}${finishedFile(run, "src/add/todos.js")}`, `${offered}\n${kept}`).toContain("Add task");
      expect(finishedFile(run, "src/main.js")).toContain("textContent: footerNote()");
      expectOwnFileKept(run);

      run = await run.reopen();
      await run.call("project.open", { workspaceDir: projectDir(run) });
      expect((await snapshot(run)).project.phase).toBe("complete");
      expect(await settled(run)).toBe(answers);
    } finally {
      await run.close();
    }
    await expectNoProcessLeft(root);
  });

  it("does not say completed while a button does nothing, and repairs it when the model can", async () => {
    const model = webModel({ deleteBroken: true, repairs: false }, true);
    const run = await webRun(model, PLAIN_IDEA);
    const root = path.dirname(run.workspaceDir);
    try {
      const answers = await planApp(run);

      // The model never fixes it.
      const failed = await build(run);
      expect(failed.end.status, failed.trail).not.toBe("completed");
      expectPlain(failed.end.message);
      expect(failed.result.behaviour.failed.map((feature) => feature.featureId), failed.trail).toEqual(["F-Delete"]);
      expect(failed.result.behaviour.failed[0]!.detail).toContain("Nothing to do");
      expect(failed.trail).toContain("build.repair_started");
      await waitFor("a stopped state", 30_000, async () => ((await snapshot(run)).project.phase === "building" ? undefined : true));
      expect((await snapshot(run)).project.phase).not.toBe("complete");
      expect(await settled(run)).toBe(answers);
      expectOwnFileKept(run);

      // Build again with a model that can: the same clicks find it, it is repaired, and only then is the app finished.
      model.faults.repairs = true;
      const from = run.events.length;
      const started = (await run.call("build.start", { wait: false, crew: "install allow-internet" }, `again-${String(Date.now())}`)) as { started: boolean };
      expect(started.started).toBe(true);
      const end = await buildEnd(run, from, 1_500_000);
      const result = run.events.slice(from).filter((event) => event.type === "build.completed").at(-1)?.payload as BuildCompletedPayload;
      const again = { from, end, result, trail: trail(run, from) };
      expect(again.trail).toContain("build.repair_done");
      expectStartedAndClickedThrough(again);
      expect(finishedFile(run, "src/delete/controls.js")).toContain("    removeItem(items, item);");
      await waitFor("the finished state", 30_000, async () => ((await snapshot(run)).project.phase === "complete" ? true : undefined));
      expectOwnFileKept(run);
    } finally {
      await run.close();
    }
    await expectNoProcessLeft(root);
  });
});
