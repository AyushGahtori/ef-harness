// The walk: a first user's way through the desktop app, on the installed app (Windows) or on the app built from
// source (Linux, to try the walk itself). After every step: a picture of the whole window and the text on screen.
// Every step ends in a hard check; after the first failure the rest is recorded as "not run", never as passed.
//
//   node scripts/ci/walk/walk.mjs --mode installed --exe "<...>\EF Harness.exe" --out <dir> [--until <step>]
//   node scripts/ci/walk/walk.mjs --mode dev --out <dir> [--until <step>]        (under xvfb-run)
//
// The stand-in AI must already listen on --ai (scripts/ci/walk/stand-in.mts).
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { driver } from "./driver.mjs";
import { bodyText, evaluate, name, targets } from "./raw-cdp.mjs";

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const at = args.indexOf(`--${name}`);
  return at >= 0 && args[at + 1] ? args[at + 1] : fallback;
};
const mode = option("mode", "installed");
const out = path.resolve(option("out", "walk-out"));
const until = option("until", "");
const ai = option("ai", "http://127.0.0.1:4177/v1");
const projectDir = path.resolve(option("project", path.join(out, "..", "walk folders", "my first app")));
const PORT = Number(option("port", "9333"));
const IDEA = "a simple to-do list app";
const KEY = "test-key-for-the-stand-in-0001";
const TASK = "Buy milk";

fs.mkdirSync(path.join(out, "steps"), { recursive: true });
fs.mkdirSync(path.join(out, "text"), { recursive: true });
fs.mkdirSync(projectDir, { recursive: true });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const app = driver(mode, { exe: option("exe", ""), port: PORT, out, projectDir });
let browser;
let main;

const pages = () => browser.contexts().flatMap((context) => context.pages());
const embeds = () => pages().filter((page) => page.url().includes("embed=1"));

async function until_(what, ms, read, every = 1000) {
  const end = Date.now() + ms;
  let last;
  for (;;) {
    try {
      const value = await read();
      if (value) return value;
    } catch (error) {
      last = error;
    }
    if (Date.now() > end) throw new Error(`${what} did not happen within ${Math.round(ms / 1000)} s${last ? ` (${String(last.message).split("\n")[0]})` : ""}`);
    await sleep(every);
  }
}

const bodyOf = (page) => page.locator("body").innerText({ timeout: 5000 });
const screen = () => bodyOf(main);

/** The EF page that is in front, if the side panel shows one. */
async function center() {
  for (const page of embeds().reverse()) {
    if ((await page.evaluate(() => document.visibilityState).catch(() => "")) === "visible") return page;
  }
  return undefined;
}

/** Opens EF Center from the command list, the way the app offers it, and returns its page. */
async function openCenter() {
  const have = async () => {
    const page = await center();
    return page && page.url().includes("tab=center") ? page : undefined;
  };
  const already = await have();
  if (already) return already;
  await main.keyboard.press("Control+Shift+P");
  await sleep(800);
  await main.keyboard.type("EF: Open EF Center");
  await sleep(1200);
  await main.keyboard.press("Enter");
  return until_("EF Center to open", 30_000, have);
}

/** Presses a button, tab or link by its words. */
async function press(page, name, ms = 20_000) {
  const target = page.getByRole("button", { name, exact: true }).or(page.getByRole("tab", { name, exact: true })).or(page.getByRole("link", { name, exact: true }));
  await until_(`a button "${name}"`, ms, async () => {
    for (const item of await target.all()) {
      if ((await item.isVisible()) && (await item.isEnabled())) {
        await item.click({ timeout: 5000 });
        return true;
      }
    }
    return false;
  });
}

const projectShown = (text) => text.includes(path.basename(projectDir)) || text.includes("EF Harness project");

const composer = () => main.getByRole("textbox").last();

async function say(text) {
  await composer().click({ timeout: 20_000 });
  await main.keyboard.type(text);
  await main.keyboard.press("Enter");
}

/** The button that sends the answer of the card on screen. */
async function submitCard() {
  const buttons = main.getByRole("button", { name: /^(Next|Submit|Send|Confirm)$/ });
  for (const button of (await buttons.all()).reverse()) {
    if ((await button.isVisible()) && (await button.isEnabled())) {
      await button.click({ timeout: 5000 });
      return true;
    }
  }
  return false;
}

/** Answers the question in front: the recommended choice, or the first one, or a typed line when it has no choices. */
async function answerCard() {
  const card = main.locator('[data-component="session-question-dock"]').last();
  if (!(await card.isVisible().catch(() => false))) return false;
  const choices = card.getByRole("option").or(card.getByRole("radio", { disabled: false })).or(card.getByRole("checkbox", { disabled: false }));
  const recommended = choices.filter({ hasText: /\(Recommended\)/ });
  const pick = (await recommended.count()) > 0 ? recommended.first() : choices.first();
  if (await pick.isVisible().catch(() => false)) {
    await pick.click({ timeout: 5000 });
    await sleep(800);
    // A choice of one moves on by itself; pressing "Next" then would pass over the question after it. Only a card
    // where the choice is still marked waits for its button.
    const marked = card.locator('[data-slot="question-option"][data-picked="true"]');
    if (await marked.first().isVisible().catch(() => false)) await submitCard();
    return true;
  }
  const field = card.getByPlaceholder(/^Type your answer/);
  if (!(await field.isVisible().catch(() => false))) return false;
  await field.fill("Only me, to keep track of my own tasks");
  await sleep(500);
  return submitCard();
}

/** Picks one choice of the card on screen by its words. */
async function choose(words) {
  await until_(`a card that offers "${words}"`, 60_000, async () => {
    const choice = main.getByText(words, { exact: true }).last();
    if (!(await choice.isVisible())) return false;
    await choice.click({ timeout: 5000 });
    return true;
  });
  await sleep(500);
  // A card with one question sends the choice itself; another has a button for it.
  await submitCard();
}

/** The frame that shows the person's own app, in the Preview. */
async function appFrame() {
  for (const page of embeds()) {
    for (const frame of page.frames()) {
      if (/^http:\/\/(127\.0\.0\.1|localhost):/.test(frame.url())) return frame;
    }
  }
  return undefined;
}

const projectHas = (file) => fs.existsSync(path.join(projectDir, ...file.split("/")));

async function connect() {
  browser = await until_("the app to answer the test's connection", 180_000, () => chromium.connectOverCDP(`http://127.0.0.1:${PORT}`), 2000);
  main = await until_("the app's window", 120_000, async () => pages().find((page) => page.url().includes("renderer/index")));
  main.setDefaultTimeout(30_000);
  await app.frameWindow(main);
}

/** Waits until EF's own backend is up: the window carries the backend's state on a hidden mark while it is not. */
const efReady = () =>
  until_("EF to finish starting", 180_000, async () => {
    const marks = await Promise.all(pages().map((page) => page.locator('[data-ef-backend-state="starting"], [data-ef-backend-state="retrying"], [data-ef-backend-state="idle"]').count().catch(() => 0)));
    return marks.every((count) => count === 0);
  });

const STEPS = [
  {
    name: "first-start",
    title: "The app starts for the first time",
    run: async () => {
      app.start();
      await connect();
      await until_("the start screen with Add project", 120_000, async () => /Add project|What do you want to build/.test(await screen()));
    },
  },
  {
    name: "new-project",
    title: "A new project in an empty folder with a space in its name",
    run: async () => {
      if (fs.readdirSync(projectDir).length > 0) throw new Error("the project folder was not empty before the walk");
      await app.chooseFolder(main, projectDir, () => shot("new-project-folder-window"));
      await until_("the box to describe the app, in the new folder", 120_000, async () => (await screen()).includes(path.basename(projectDir)) && (await composer().isVisible()));
      await efReady();
    },
  },
  {
    name: "idea-without-ai",
    title: "The idea is typed before any AI is connected",
    run: async () => {
      await say(IDEA);
      await until_("EF to say how to connect an AI", 120_000, async () => /no model key|Connect a model to start/i.test(await screen()));
    },
  },
  {
    name: "connect-ai",
    title: "The AI is connected: a key and an address, under System, Connections",
    run: async () => {
      await press(main, "Connect a model", 60_000);
      const page = await until_("the Connections page", 60_000, async () => {
        const found = await center();
        return found && /Connect your AI/.test(await bodyOf(found)) ? found : undefined;
      });
      const customSelect = page.locator('[data-field="key-provider"]');
      if (await customSelect.count()) {
        await customSelect.first().click();
        await page.locator('[data-ef-select-menu="true"] [data-option-value="custom"]').first().click();
      } else {
        await page.locator("select").filter({ hasText: "Another service" }).selectOption("custom");
      }
      await page.locator('[data-field="key-address"]').fill(ai);
      await page.locator('input[type="password"]').first().fill(KEY);
      await shot("connect-ai-filled");
      await press(page, "Save key");
      await until_("the page to say the key is saved", 60_000, async () => /Your key is saved/.test(await bodyOf(page)));
    },
  },
  {
    name: "idea",
    title: "The idea again, and EF asks a question",
    run: async () => {
      await say(IDEA);
      await until_("a first question", 180_000, async () => /\(Recommended\)/.test(await screen()));
    },
  },
  {
    name: "questions",
    title: "The questions are answered by clicking",
    run: async () => {
      let answered = 0;
      const end = Date.now() + 8 * 60_000;
      while (!/Plan ready: \d+ tasks?/.test(await screen())) {
        const stopped = /Planning stopped[^\n]*|Could not get a reply[^\n]*/.exec(await screen());
        if (stopped) throw new Error(stopped[0]);
        if (Date.now() > end) throw new Error(`no plan after ${answered} answers`);
        if (await answerCard().catch(() => false)) {
          answered += 1;
          await shot(`questions-${String(answered)}`);
        }
        await sleep(2000);
      }
      if (answered === 0) throw new Error("a plan appeared without any question");
      return `${answered} answers clicked`;
    },
  },
  {
    name: "plan",
    title: "The plan can be read",
    run: async () => {
      const text = await screen();
      if (!/Plan ready: \d+ tasks?/.test(text) || !/Estimated build/.test(text) || !/Start build/.test(text)) throw new Error("the card does not show the plan, its cost and Start build");
      if (/\(no answer\)/.test(text)) throw new Error("a question was passed over without an answer");
      const page = await openCenter();
      await press(page, "Plan");
      await press(page, "Spec & Plan");
      await until_("the plan page", 60_000, async () => /Start build|Version 1|Nothing is built until/i.test(await bodyOf(page)));
      return /Plan ready: [^.]*/.exec(text)?.[0] ?? "";
    },
  },
  {
    name: "start-build",
    title: "Start build is allowed and pressed",
    run: async () => {
      await choose("Start build");
      await until_("the chat to say the build started", 120_000, async () => /Build started/.test(await screen()));
    },
  },
  {
    name: "ready",
    title: "EF says the app is ready",
    run: async () => {
      const end = Date.now() + 15 * 60_000;
      let pictured = Date.now();
      for (;;) {
        const text = await screen();
        const done = /Your app is ready\.[^\n]*/.exec(text);
        if (done) {
          if (!/ 0 failed/.test(done[0])) throw new Error(done[0].slice(0, 300));
          return done[0].slice(0, 600);
        }
        const failed = /(Build stopped|The build stopped|Build failed|finished with problems|Planning stopped)[^\n]*/i.exec(text);
        if (failed) throw new Error(failed[0].slice(0, 300));
        if (Date.now() > end) throw new Error("the build did not report its end in 15 minutes");
        if (Date.now() - pictured > 45_000) {
          pictured = Date.now();
          await shot("ready-building");
        }
        await sleep(3000);
      }
    },
  },
  {
    name: "open-my-app",
    title: "Open my app shows the running app",
    run: async () => {
      const page = await openCenter();
      await press(page, "Result");
      await press(page, "Your app");
      await until_("the card that says the app is ready", 60_000, async () => /Your app is ready|nobody has tried/.test(await bodyOf(page)));
      await shot("open-my-app-card");
      await press(page, "Open my app");
      await until_("the app itself on screen", 180_000, async () => {
        const frame = await appFrame();
        return frame && (await frame.getByLabel("New task").isVisible());
      });
    },
  },
  {
    name: "add-task",
    title: "A task is added in the new app",
    run: async () => {
      const frame = await appFrame();
      if (!frame) throw new Error("the app is not on screen");
      await frame.getByLabel("New task").fill(TASK);
      await frame.getByRole("button", { name: /^Add/ }).first().click();
      await until_("the task in the list", 30_000, async () => {
        const text = await frame.locator("body").innerText();
        return text.includes(TASK) && /0 of \d+ done/.test(text);
      });
      await frame.getByLabel(`Done: ${TASK}`).first().scrollIntoViewIfNeeded().catch(() => undefined);
    },
  },
  {
    name: "put-in-folder",
    title: "Put it in my folder",
    run: async () => {
      if (projectHas("src/add/list.ts")) throw new Error("the code was already in the folder before the click");
      const page = await openCenter();
      await press(page, "Result");
      await press(page, "Your app");
      await press(page, "Put it in my folder");
      await until_("the code to be in the folder", 120_000, async () => projectHas("src/add/list.ts"));
      await until_("the page to say so", 60_000, async () => /It is in your folder/.test(await bodyOf(page)));
    },
  },
  {
    name: "close-and-open",
    title: "EF is closed and opened again, and after a full restart: the project is still there",
    run: async () => {
      await sleep(5000);
      // First as a person does it: the close button, then opening EF again.
      const tray = await app.closeWindow(main);
      if (tray) {
        await app.openAgain();
        await until_("the project after opening EF again", 60_000, async () => projectShown(await screen()));
        await shot("close-and-open-from-the-tray");
      }
      // Then a real restart: every program of EF ends, and the next start has only what was saved.
      await browser.close().catch(() => undefined);
      browser = undefined;
      await app.endAll();
      // A fresh debugging port avoids a bind clash if Windows keeps the old socket in TIME_WAIT.
      const restartPort = PORT + 2;
      app.start(restartPort);
      // Read page by page from here: see raw-cdp.mjs.
      const window_ = await until_("the app's window after the restart", 180_000, async () => (await targets(restartPort)).find((target) => target.url.includes("renderer/index")), 2000);
      main = {
        url: () => window_.url,
        evaluate: (fn) => evaluate(window_, fn),
        locator: () => ({ innerText: () => evaluate(window_, bodyText) }),
      };
      await app.frameWindow(main);
      await until_("the project in the window", 120_000, async () => projectShown(await screen()));
      await shot("close-and-open-first-sight");
      await until_("the chat from before", 60_000, async () => (await screen()).includes("Your app is ready") || (await screen()).includes(IDEA));
      // The backend's own state must be back too: the EF page says it, or, with that page closed, the header does.
      let answers = [];
      try {
        await until_("EF to say the build is complete", 90_000, async () => {
          answers = await Promise.all((await targets(restartPort)).map(async (target) => ({ target, text: await evaluate(target, bodyText, 5000).catch(() => undefined) })));
          return answers.some(({ text }) => /Build complete|· Complete ·/.test(text ?? ""));
        });
      } finally {
        console.log(`pages after the restart: ${answers.map(({ target, text }) => `${name(target)} ${text === undefined ? "(no answer)" : "answers"}`).join(", ")}`);
      }
      if (!projectHas("src/add/list.ts")) throw new Error("the code is gone from the folder");
    },
  },
];

async function textNow() {
  const parts = [`== window\n${await screen().catch((error) => `not readable: ${error.message}`)}`];
  const page = browser ? await center().catch(() => undefined) : undefined;
  if (page) parts.push(`== EF page (${page.url().split("?")[1] ?? ""})\n${await bodyOf(page).catch(() => "not readable")}`);
  const frame = browser ? await appFrame().catch(() => undefined) : undefined;
  if (frame) parts.push(`== the app\n${await frame.locator("body").innerText({ timeout: 3000 }).catch(() => "not readable")}`);
  return parts.join("\n\n");
}

let pictures = 0;
async function shot(name) {
  pictures += 1;
  const stem = `${String(pictures).padStart(2, "0")}-${name}`;
  await app.picture(main, path.join(out, "steps", `${stem}.png`)).catch((error) => console.log(`no picture for ${stem}: ${error.message}`));
  if (main) fs.writeFileSync(path.join(out, "text", `${stem}.txt`), await textNow().catch((error) => `no text: ${error.message}`));
}

const results = [];
let failed = false;
let stopped = false;
for (const step of STEPS) {
  if (failed || stopped) {
    results.push({ step: step.name, title: step.title, result: "not run" });
    continue;
  }
  const began = Date.now();
  console.log(`::group::${step.name}: ${step.title}`);
  try {
    const note = await step.run();
    await sleep(1500);
    await shot(step.name);
    results.push({ step: step.name, title: step.title, result: "passed", seconds: Math.round((Date.now() - began) / 1000), ...(note ? { note } : {}) });
  } catch (error) {
    failed = true;
    await shot(`${step.name}-FAILED`);
    const message = String(error.message ?? error).slice(0, 1500);
    results.push({ step: step.name, title: step.title, result: "FAILED", seconds: Math.round((Date.now() - began) / 1000), error: message });
    console.log(`FAILED: ${message}`);
    console.log(main ? (await textNow().catch(() => "")).slice(-3000) : "");
  }
  console.log("::endgroup::");
  console.log(`${step.name}: ${results.at(-1).result} (${results.at(-1).seconds} s)`);
  fs.writeFileSync(path.join(out, "walk.json"), `${JSON.stringify(results, null, 2)}\n`);
  if (step.name === until) stopped = true;
}
fs.writeFileSync(path.join(out, "walk.json"), `${JSON.stringify(results, null, 2)}\n`);
console.log(results.map((item) => `${item.result.padEnd(8)} ${item.step}`).join("\n"));
await browser?.close().catch(() => undefined);
app.stop();
process.exit(failed ? 1 : 0);
