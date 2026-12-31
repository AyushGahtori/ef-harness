// covers: AREA-APP — what a person does in the desktop app, on an isolated profile: open a folder, set the model, describe an
// app, answer, read the plan, start the build, take the code, close and reopen. The model is a scripted server on 127.0.0.1.
// One launch for steps 1–6, one relaunch for step 7. A step that cannot run is BLOCKED: it fails, and says what was on screen.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeFusedApp, fusedApp, useStandInModel, type FusedApp } from "@ef-harness/test-kit";
import { forkDesktopDir, processesOf } from "../../packages/test-kit/src/fused-app.ts";
import { startStandInModel, type StandIn } from "./support/standin-model.js";

const FAKE_KEY = "fused-test-not-a-real-key";
const STEP_MS = 4_000;
/**
 * The first key save starts the Windows vault's PowerShell bridge, which compiles C# before it answers. The product
 * allows that start 45 s (BRIDGE_START_MS), so the page cannot be asked for an outcome sooner; the time is printed.
 */
const SAVE_MS = 50_000;
const IDEA = "Build a small web app where my team posts a daily standup note and reads the others. Keep everything in the browser.";
/** Planning and building are real work (git, checks, a worker per task), so they have their own bounds. */
const PLAN_MS = 180_000;
const BUILD_MS = 420_000;
/** A screenshot of every step, kept with the test results whether the step passed or not. */
const SHOTS = path.resolve("test-results", "desktop-smoke");
/** Survives profile deletion so a BLOCKED step still has a dump path after the run. */
const EVIDENCE_KEEP = path.join(os.tmpdir(), "efh-l1-evidence");

// Without the built desktop app (the fork beside the repository) there is nothing to drive.
const built = ["out/main/index.js", `node_modules/electron/dist/${process.platform === "win32" ? "electron.exe" : "electron"}`].every((file) =>
  existsSync(path.join(forkDesktopDir(), file)),
);
let fused: FusedApp;
let model: StandIn;
const lines: string[] = [];
/** The steps that passed: a later step that needs one says so instead of failing on an empty screen. */
const passed = new Set<number>();

beforeAll(async () => {
  model = await startStandInModel();
  useStandInModel(model.url);
  fused = await fusedApp();
}, 55_000);

afterAll(async () => {
  const profile = fused?.profileDir;
  const port = fused?.port ?? 0;
  if (profile) {
    const from = path.join(profile, "evidence");
    try {
      cpSync(from, EVIDENCE_KEEP, { recursive: true });
    } catch {
      // No dump was written, or the profile was already removed.
    }
  }
  await closeFusedApp();
  useStandInModel(undefined);
  await model?.close();
  const left = profile ? await processesOf(profile, port) : [];
  console.log(`LEFT RUNNING: ${left.length === 0 ? "none" : left.join(" ")}`);
  console.log(`EVIDENCE: ${EVIDENCE_KEEP}`);
  console.log(lines.join("\n"));
}, 25_000);

function note(step: number, status: "PASS" | "BLOCKED", evidence: string): void {
  const line = `STEP ${step}: ${status} — ${evidence}`;
  lines.push(line);
  console.log(line);
}

/** The window as it looks now. Taken by the app itself: the window is kept off the screen, where a page capture can stall. */
async function shot(name: string): Promise<void> {
  const png = await Promise.race([
    fused.app
      .evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0]?.webContents.capturePage())?.toPNG().toString("base64") ?? "")
      .catch(() => ""),
    new Promise<string>((done) => setTimeout(() => done(""), 8_000)),
  ]);
  if (png === "") return;
  mkdirSync(SHOTS, { recursive: true });
  writeFileSync(path.join(SHOTS, `${name}.png`), Buffer.from(png, "base64"));
}

/** One step: PASS with what was seen, or BLOCKED with the screen and the logs, and the test fails. */
async function step(number: number, needs: readonly number[], searched: string, run: () => Promise<string>): Promise<void> {
  const missing = needs.filter((need) => !passed.has(need));
  try {
    if (missing.length > 0) throw new Error(`needs step ${missing.join(" and ")}, which did not pass`);
    const seen = await run();
    passed.add(number);
    note(number, "PASS", seen);
  } catch (error) {
    const why = error instanceof Error ? error.message.split("\n")[0] : String(error);
    note(number, "BLOCKED", `${why}. ${await dump(`step${number}`, searched)}`);
    throw new Error(`step ${number} is BLOCKED: ${why}`);
  } finally {
    await shot(`step${number}`);
  }
}

/** The end of every log this run's app, service and daemon wrote: they say why a step found nothing. Secrets are cut out. */
function logTails(dir: string): string {
  const parts: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile() || !/\.(log|jsonl)$/.test(entry.name)) continue;
    const file = path.join(entry.parentPath, entry.name);
    const tail = readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean).slice(-15);
    const clean = tail.map((line) =>
      line.slice(0, 300).replace(/(token|password|authorization|secret|api.?key)([^A-Za-z0-9]{1,6})[^\s"',\\]+/gi, "$1$2<cut>").replace(/[A-Za-z0-9_-]{40,}/g, "<cut>"),
    );
    parts.push(`--- ${path.relative(dir, file)}\n${clean.join("\n")}`);
  }
  return parts.join("\n");
}

/** Main-window text plus every webContents document (embeds are not in the window DOM). */
async function dump(name: string, searched: string): Promise<string> {
  const dir = path.join(fused.profileDir, "evidence");
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.txt`);
  const title = await fused.window.title().catch(() => "");
  const windowIds = await fused.window
    .locator("[data-testid]")
    .evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.testid ?? ""))
    .catch(() => [] as string[]);
  const windowText = await fused.window.locator("body").innerText({ timeout: 2_000 }).catch((error: Error) => error.message);
  const embeds = await fused.app
    .evaluate(async ({ webContents }) => {
      const parts: string[] = [];
      for (const contents of webContents.getAllWebContents()) {
        const url = contents.getURL();
        const body = await contents
          .executeJavaScript(
            "(() => { const ids = [...document.querySelectorAll('[data-testid]')].map((el) => el.getAttribute('data-testid')).join(','); const text = document.body ? document.body.innerText.slice(0, 1500) : ''; return ids + '\\n' + text; })()",
          )
          .catch(() => "");
        parts.push(`URL ${url}\n${String(body)}`);
      }
      return parts.join("\n---\n");
    })
    .catch((error: Error) => error.message);
  writeFileSync(
    file,
    `searched=${searched}\nstand-in model requests=${model.seen.length}\ntitle=${title}\nwindow-testids=${windowIds.join(",")}\n\n${windowText.slice(0, 2500)}\n\nEMBEDS\n${embeds}\n\nLOGS\n${logTails(fused.profileDir)}\n`,
  );
  return file;
}

async function windowShown(selector: string, ms = STEP_MS): Promise<boolean> {
  return fused.window.locator(selector).first().waitFor({ state: "visible", timeout: ms }).then(
    () => true,
    () => false,
  );
}

const pause = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

/** The session composer. Its hint is a div, not a placeholder attribute, so getByPlaceholder never matches it. */
function composer() {
  return fused.window.getByRole("textbox", { name: "Prompt" });
}

/** Everything written in the window now. */
const screen = (): Promise<string> => fused.window.locator("body").innerText({ timeout: 5_000 }).catch(() => "");

/** The card above the composer that asks the person something. */
const card = () => fused.window.locator('[data-component="dock-prompt"]').last();
const cardText = (): Promise<string> => card().innerText({ timeout: 1_000 }).catch(() => "");

/** Picks an answer on the card, and sends it when the card does not send by itself. */
async function answer(choice: string | RegExp): Promise<void> {
  await card().getByText(choice).first().click({ timeout: STEP_MS });
  await pause(700);
  const send = card().getByRole("button", { name: /^(Next|Send|Submit)$/ });
  if (await send.last().isEnabled({ timeout: 500 }).catch(() => false)) await send.last().click({ timeout: 2_000 }).catch(() => undefined);
}

/** Waits for the screen to say something; answers nothing. */
async function waitForScreen(wanted: RegExp, ms: number): Promise<string> {
  const deadline = Date.now() + ms;
  for (;;) {
    const found = wanted.exec(await screen());
    if (found) return found[0];
    if (Date.now() > deadline) throw new Error(`the screen never said ${String(wanted)}`);
    await pause(1_000);
  }
}

/** Opens the command palette (Ctrl+K) and runs a command by its title. */
async function runPalette(title: string): Promise<void> {
  await fused.window.keyboard.press("Control+k");
  const search = fused.window.getByPlaceholder(/Search (files, commands, and sessions|commands and sessions)/);
  await search.waitFor({ state: "visible", timeout: STEP_MS });
  await search.fill(title);
  await fused.window.keyboard.press("Enter");
}

/** On the EF settings page, gives every part of the team the model this computer serves, as a person with one would. */
async function chooseTeamModel(): Promise<number> {
  await runPalette("EF: Model settings");
  const rows = fused.window.locator('[data-action^="ef-role-"]');
  await rows.last().waitFor({ state: "visible", timeout: 20_000 });
  const count = await rows.count();
  for (let index = 0; index < count; index += 1) {
    const row = rows.nth(index);
    const choice = row.locator('[data-component="select-v2"]');
    // The list is locked while a choice is being saved, and the models arrive a moment after the page: try until it shows.
    for (let attempt = 0; attempt < 8 && !/stand-in/i.test((await row.textContent()) ?? ""); attempt += 1) {
      await choice.focus();
      await fused.window.keyboard.press("Enter");
      await pause(300);
      await fused.window.keyboard.press("ArrowDown");
      await pause(150);
      await fused.window.keyboard.press("Enter");
      await pause(1_000);
    }
    if (!/stand-in/i.test((await row.textContent()) ?? "")) throw new Error(`the model for ${(await row.textContent()) ?? "a role"} could not be chosen`);
  }
  // No web look-up while planning: with the key of step 2 saved it would ask the real provider.
  const lookUp = fused.window.locator('[data-component="select-v2"]').filter({ hasText: /^(On|Off)$/ }).first();
  for (let attempt = 0; attempt < 8 && ((await lookUp.textContent()) ?? "") !== "Off"; attempt += 1) {
    await lookUp.focus();
    await fused.window.keyboard.press("Enter");
    await pause(300);
    await fused.window.keyboard.press("ArrowDown");
    await pause(150);
    await fused.window.keyboard.press("Enter");
    await pause(1_000);
  }
  await fused.window.getByRole("button", { name: "Back to app" }).first().click();
  return count;
}

/** Every file below the project folder, without git's own. */
const projectFiles = (): string[] =>
  existsSync(fused.projectDir)
    ? readdirSync(fused.projectDir, { recursive: true }).map((file) => String(file).split(path.sep).join("/")).filter((file) => !file.split("/").includes(".git"))
    : [];

/** Picks the team's model, describes the app and answers until there is a plan. Says what was seen. */
async function describeAndPlan(): Promise<string> {
  const roles = await chooseTeamModel();
  await composer().click({ timeout: 20_000 });
  await fused.window.keyboard.type(IDEA);
  await fused.window.keyboard.press("Enter");
  const deadline = Date.now() + PLAN_MS;
  let answered = 0;
  while (!/Plan ready: \d+ tasks?/.test(await screen())) {
    const stopped = /Planning stopped[^\n]*|There is no model[^\n]*/.exec(await screen());
    if (stopped) throw new Error(stopped[0]);
    if (Date.now() > deadline) throw new Error(`no plan after ${String(answered)} answers`);
    if (/\(Recommended\)/.test(await cardText())) {
      await answer(/\(Recommended\)/);
      answered += 1;
    }
    await pause(2_000);
  }
  if (answered === 0) throw new Error("a plan appeared without any question being asked");
  if (model.seen.length === 0) throw new Error("the model on this computer was never called");
  return `${String(roles)} team models chosen; ${String(answered)} questions answered; ${/Plan ready: [^.]*/.exec(await screen())?.[0] ?? ""}`;
}

describe.skipIf(!built)("fused app smoke journey", () => {
  it("1. the window opens with the project folder", async () => {
    await step(1, [], "Open project button or Prompt composer", async () => {
      const title = await fused.window.title();
      expect(title).toContain("EF Harness");
      if (!fused.projectOpened) throw new Error(`title ${JSON.stringify(title)}; the project folder did not open`);
      // The composer names EF's own model once its plugin is loaded; its commands and settings page come with it.
      await waitForScreen(/EF Brain/, 60_000);
      return `title ${JSON.stringify(title)}; session open; window ready ${fused.readyMs}ms; port ${fused.port}`;
    });
  }, 90_000);

  it("2. a key typed into EF's settings is saved", async () => {
    await step(2, [1], "EF: Model settings, input[type=password], button Save key, Last save", async () => {
      // A model is already connected here, so the settings page is opened as a person would open it.
      await runPalette("EF: Model settings");
      try {
        const key = fused.window.locator('input[type="password"]').first();
        await key.waitFor({ state: "visible", timeout: 20_000 });
        await key.fill(FAKE_KEY);
        const clicked = Date.now();
        await fused.window.getByRole("button", { name: "Save key" }).click({ timeout: STEP_MS });
        const outcome = fused.window.getByText(/Last save:/);
        const said = await outcome.waitFor({ state: "visible", timeout: SAVE_MS }).then(() => outcome.innerText(), () => "");
        console.log(`step 2: the key save ${said ? "answered" : "had not answered"} after ${String(Date.now() - clicked)} ms`);
        if (!said || /not saved/i.test(said)) throw new Error(`the key page did not record a save (${said || "no outcome"})`);
        return said;
      } finally {
        await fused.window.keyboard.press("Escape").catch(() => undefined);
      }
    });
  });

  it("3. describe an app and answer the questions until there is a plan", async () => {
    // Needs the window, not the key: the model on this computer needs none.
    await step(3, [1], "Model per role, the composer, question cards, Plan ready", async () => {
      return describeAndPlan();
    });
  }, PLAN_MS + 120_000);

  it("4. the plan preview says what will be built and offers to start", async () => {
    await step(4, [3], "Plan ready, Estimated build, Start build, Review plan first", async () => {
      const said = await waitForScreen(/Plan ready: \d+ tasks?[^\n]*Estimated build[^\n]*/, 30_000);
      const offer = await cardText();
      for (const choice of ["Start build", "Start without installing", "Review plan first", "Change something"]) {
        if (!offer.includes(choice)) throw new Error(`the start card does not offer ${choice}`);
      }
      return said.slice(0, 200);
    });
  });

  it("5. start the build and see it through", async () => {
    await step(5, [4], "Start without installing, Build started, tasks accepted", async () => {
      // Without installing: the build downloads nothing.
      await answer("Start without installing");
      await waitForScreen(/Build started/, 60_000);
      const deadline = Date.now() + BUILD_MS;
      for (;;) {
        const report = /(\d+) tasks? accepted, 0 failed/.exec(await screen());
        if (report) return report[0];
        // A build that fails is also reported as "Planning stopped at coding": stop there and show the screen.
        const failed = /\d+ tasks? accepted, [1-9]\d* failed|Build (stopped|failed|finished with)[^\n]*|Planning stopped[^\n]*/i.exec(await screen());
        if (failed) throw new Error(failed[0]);
        if (Date.now() > deadline) throw new Error("the build did not report its end");
        if ((await cardText()).includes("Leave it for now")) await answer("Leave it for now");
        await pause(3_000);
      }
    });
  }, BUILD_MS + 120_000);

  it("6. put the code in the project folder", async () => {
    await step(6, [5], "Put it in my folder, src/core/index.ts", async () => {
      // The offer to install and try the app can be in front of it: a person who wants the code only leaves that one.
      for (const until = Date.now() + 60_000; ; await pause(1_000)) {
        const card = await cardText();
        if (card.includes("Put it in my folder")) break;
        if (card.includes("Leave it for now")) await answer("Leave it for now");
        if (Date.now() > until) throw new Error("the card that puts the build in the folder never showed");
      }
      await answer("Put it in my folder");
      const deadline = Date.now() + 60_000;
      while (!projectFiles().some((file) => file.endsWith("src/core/index.ts"))) {
        if (Date.now() > deadline) throw new Error(`the folder holds ${projectFiles().slice(0, 20).join(", ") || "nothing"}`);
        await pause(1_000);
      }
      return `${String(projectFiles().filter((file) => file.endsWith(".ts")).length)} source files in the project folder`;
    });
  }, 120_000);

  it("7. close and reopen: the chat, the finished state and the files are all there", async () => {
    await step(7, [6], "the header, the description, Build started, the project files", async () => {
      // Let the last reply finish before the app is closed.
      await pause(5_000);
      const before = projectFiles().sort();
      const asked = model.seen.length;
      await fused.close({ keepProfile: true });
      fused = await fusedApp();
      // The header says where the project stands. The chat opens at its end, so a person scrolls up for the rest.
      // With a side panel open the header is drawn short, and the whole line is what pointing at it shows.
      let header = "";
      const opened = Date.now();
      const line = async (): Promise<string> =>
        (await fused.window.locator("[data-ef-status]").first().getAttribute("title", { timeout: 2_000 }).catch(() => "")) ?? "";
      // Every change of the header is logged. After the bound it is watched a little longer only to say, in the failure,
      // whether it was late or stuck: the step fails either way.
      for (let shown = ""; !/Complete/.test(header); await pause(1_000)) {
        header = await line();
        if (header !== shown) console.log(`step 7: header after ${String(Date.now() - opened)}ms: ${(shown = header) || "no header"}`);
        if (Date.now() - opened > 60_000) break;
      }
      if (!/Complete/.test(header)) {
        const first = header;
        for (const until = Date.now() + 60_000; !/Complete/.test(header) && Date.now() < until; await pause(1_000)) header = await line();
        const after = /Complete/.test(header) ? `it did ${String(Date.now() - opened)}ms after reopening` : "it still had not 2 minutes after reopening";
        throw new Error(`the header did not say the project is complete within 60s (${first || "no header"}); ${after}`);
      }
      const seen = [await screen()];
      // The wheel goes to whatever is under the pointer: just above the message box is the chat, side panel or not.
      const box = await composer().boundingBox({ timeout: 10_000 });
      if (!box) throw new Error("the message box is not on screen");
      await fused.window.mouse.move(box.x + box.width / 2, box.y - 200);
      for (let turn = 0; turn < 80 && !seen.at(-1)?.includes(IDEA); turn += 1) {
        await fused.window.mouse.wheel(0, -600);
        await pause(500);
        seen.push(await screen());
      }
      const chat = seen.join("\n");
      if (!chat.includes(IDEA)) throw new Error("the description typed before closing is not in the chat");
      if (!/Build started/.test(chat)) throw new Error("the start of the build is not in the chat");
      // The report ends the build's own turn, so it is kept with the chat.
      if (!/\d+ tasks? accepted, 0 failed\..{0,40}Final check/s.test(chat)) throw new Error("the end-of-build report is not in the chat");
      // Opening the app is not a message: nothing may be asked of a model until the person says something.
      await pause(10_000);
      if (model.seen.length !== asked) throw new Error(`reopening asked the model ${String(model.seen.length - asked)} time(s) with nobody typing`);
      const missing = before.filter((file) => !projectFiles().includes(file));
      if (missing.length > 0) throw new Error(`files gone after reopening: ${missing.slice(0, 5).join(", ")}`);
      return `the chat from the description to the build start, "${header}" and ${String(before.length)} files; ready ${fused.readyMs}ms`;
    });
  }, 200_000);
});

/** Runs a script in the EF Center page, which the app shows beside the chat in its own web view. */
const inCenter = (script: string): Promise<string> =>
  fused.app.evaluate(async ({ webContents }, code) => {
    const page = webContents.getAllWebContents().find((contents) => contents.getURL().includes("embed=1"));
    return page ? String(await page.executeJavaScript(code)) : "no EF Center page";
  }, script);

/** Waits until a script in EF Center answers "ok"; otherwise says what it answered. */
async function doInCenter(what: string, script: string): Promise<void> {
  let said = "";
  for (const until = Date.now() + 30_000; said !== "ok"; await pause(1_000)) {
    said = await inCenter(script);
    if (said !== "ok" && Date.now() > until) throw new Error(`EF Center: ${what}: ${said}`);
  }
}

const press = (label: string): string =>
  `(() => { const button = [...document.querySelectorAll("button, a, [role=tab]")].find((item) => item.textContent.trim() === ${JSON.stringify(label)} && !item.disabled); if (!button) return "no button ${label}"; button.click(); return "ok"; })()`;

/** The Project limit field of the Models & Budget page. The card of a waiting build can show another one. */
const LIMIT = `document.querySelector('[data-panel="models"] [data-budget="budget.setCap"]')`;
const typeLimit = (dollars: number): string =>
  `(() => { const field = ${LIMIT}; if (!field) return "no Project limit box: " + document.body.innerText.slice(0, 600); const input = field.querySelector("input"); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "${String(dollars)}"); input.dispatchEvent(new Event("input", { bubbles: true })); return "ok"; })()`;
const PRESS_SAVE = `(() => { const save = [...(${LIMIT}?.querySelectorAll("button") ?? [])].find((item) => item.textContent.trim() === "Save"); if (!save || save.disabled) return save ? "Save is off" : "no Save button"; save.click(); return "ok"; })()`;
/** The limit is the first figure beside the name; the spend after it must not be taken for it. */
const limitShown = (dollars: number): string =>
  `(() => { const facts = ${LIMIT}?.querySelector(".ef-budget-facts"); return facts?.querySelector("span")?.textContent === "$${dollars.toFixed(2)}" ? "ok" : "shown: " + (facts?.textContent ?? "no field"); })()`;

/** Types a Project limit on the Models & Budget page and saves it, as a person does; a raise is confirmed. */
async function setProjectLimit(dollars: number): Promise<void> {
  // With the side panel closed, the parked notice has the button that opens it.
  if ((await inCenter('"open"')) === "no EF Center page") {
    await fused.window.getByRole("button", { name: "Open EF Center" }).first().click({ timeout: 20_000 });
    for (const until = Date.now() + 30_000; (await inCenter('"open"')) !== "open"; await pause(1_000)) {
      if (Date.now() > until) throw new Error("Open EF Center opened no EF Center page");
    }
    await pause(3_000);
  }
  if ((await inCenter(press("Models & Budget"))) !== "ok") {
    await doInCenter("show every page", press("See all"));
    await doInCenter("open System", press("System"));
    await doInCenter("open Models & Budget", press("Models & Budget"));
  }
  await doInCenter("type the limit", typeLimit(dollars));
  await pause(500);
  await doInCenter("press Save", PRESS_SAVE);
  await pause(1_000);
  await inCenter(press("Raise it"));
  await doInCenter("see the new limit", limitShown(dollars));
}

/** Sends a slash command from the composer. */
async function command(text: string): Promise<void> {
  await composer().click({ timeout: 20_000 });
  await fused.window.keyboard.type(text);
  await fused.window.keyboard.press("Enter");
  await pause(800);
  // The first Enter can only pick the command from the list.
  if (((await composer().textContent()) ?? "").includes(text.slice(1))) await fused.window.keyboard.press("Enter");
}

async function headerSays(wanted: RegExp, ms: number): Promise<string> {
  let header = "";
  for (const until = Date.now() + ms; !wanted.test(header); await pause(1_000)) {
    header = (await fused.window.locator("[data-ef-status]").first().getAttribute("title", { timeout: 2_000 }).catch(() => "")) ?? "";
    if (!wanted.test(header) && Date.now() > until) throw new Error(`the header never said ${String(wanted)} (${header || "no header"})`);
  }
  return header;
}

/** Closes and opens the app: the closing line is in the chat once, the header says the same, and no model is asked. */
async function reopened(line: RegExp, header: RegExp): Promise<string> {
  await pause(5_000);
  const asked = model.seen.length;
  await fused.close({ keepProfile: true });
  fused = await fusedApp();
  const shown = await headerSays(header, 60_000);
  await waitForScreen(line, 30_000);
  await pause(10_000);
  const times = (await screen()).match(new RegExp(line.source, "g"))?.length ?? 0;
  if (times !== 1) throw new Error(`the closing line is in the chat ${String(times)} times`);
  if (model.seen.length !== asked) throw new Error(`reopening asked the model ${String(model.seen.length - asked)} time(s) with nobody typing`);
  return `line once; ${shown}`;
}

/**
 * A person with a priced model: a low Project limit typed in EF Center parks the build, a raise carries it on, and
 * /stop ends it. After each the app is closed and opened again, and the chat and the header still say how it stands.
 */
describe.skipIf(!built)("fused app: how a build ends stays on screen", () => {
  beforeAll(async () => {
    await closeFusedApp();
    // Twenty-five thousand dollars a million tokens, one token each way: five cents a call, and nobody is billed.
    useStandInModel(model.url, 25_000);
    fused = await fusedApp();
  }, 55_000);

  it("8. plan the app again, with a priced model", async () => {
    await step(8, [], "Plan ready and the start card", async () => {
      await waitForScreen(/EF Brain/, 60_000);
      const planned = await describeAndPlan();
      await waitForScreen(/Estimated build/, 30_000);
      return planned;
    });
  }, PLAN_MS + 180_000);

  it("9. a build over the Project limit parks, and says where the limit is raised", async () => {
    await step(9, [8], "Models & Budget, Project limit, spending cap reached, header Paused", async () => {
      await setProjectLimit(0.5);
      await answer("Start without installing");
      const said = await waitForScreen(/spending cap reached[^\n]*Models & Budget[^\n]*\/resume/, 120_000);
      const header = await headerSays(/Paused|Parked/, 60_000);
      return `${said.slice(0, 120)} | ${header}`;
    });
  }, 300_000);

  it("10. opened again, the parked build is still said, once, and nothing is asked", async () => {
    await step(10, [9], "the cap line in the chat once, header Paused, no model call", async () => reopened(/spending cap reached/, /Paused|Parked/));
  }, 200_000);

  it("11. raised and resumed, then stopped by the person", async () => {
    await step(11, [10], "Raise it, /resume, /stop, header", async () => {
      await setProjectLimit(500);
      model.holdWorkers = true;
      const before = model.seen.length;
      // Reopened, the chat first asks: its Resume is what /resume does.
      if ((await cardText()).includes("Resume the stopped build work")) await answer("Resume the stopped build work");
      else await command("/resume");
      for (const until = Date.now() + 120_000; model.seen.length === before; await pause(1_000)) {
        if (Date.now() > until) throw new Error("the resumed build never asked its coder");
      }
      await pause(3_000);
      await command("/stop");
      const said = await waitForScreen(/(Build stopped|You stopped)[^\n]*\/resume/, 90_000);
      const header = await headerSays(/Build stopped/, 60_000);
      return `${said.slice(0, 120)} | ${header}`;
    });
  }, 300_000);

  it("12. opened again, the stopped build is still said, and nothing is asked", async () => {
    await step(12, [11], "the stop line in the chat, header Build stopped, no model call", async () => reopened(/(Build stopped|You stopped)[^\n]*\/resume/, /Build stopped/));
  }, 200_000);
});
