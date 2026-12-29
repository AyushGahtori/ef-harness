// What the walk needs from the computer: start and close the app, give its window the size 1280x800, photograph it,
// and answer the system's own "choose a folder" window. "installed" is the installed app on Windows. "dev" is the app
// built from source, under X on Linux, to try the walk before a run on Windows.
import { execFile, execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../../..");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const run = promisify(execFile);

export function driver(mode, options) {
  return mode === "installed" ? installed(options) : dev(options);
}

function installed({ exe, port, out }) {
  if (!exe || !fs.existsSync(exe)) throw new Error(`no installed app at ${exe}`);
  let child;
  const windows = async (action, extra = []) => {
    const { stdout } = await run(
      "powershell.exe",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(here, "window.ps1"), "-Action", action, ...extra],
      { timeout: 90_000, windowsHide: true },
    );
    return stdout.trim();
  };
  return {
    start(overridePort = port) {
      const log = fs.openSync(path.join(out, "app-output.log"), "a");
      // The port is opened only here, by the test: see patch-for-test.mjs.
      child = spawn(exe, [`--remote-debugging-port=${String(overridePort)}`], { stdio: ["ignore", log, log] });
    },
    async frameWindow() {
      console.log(await windows("size"));
    },
    async picture(_page, file) {
      await windows("shot", ["-Path", file]);
    },
    async chooseFolder(page, folder, seen) {
      // A first start opens on a "Default Project"; another folder is added from the project name under the box.
      const chip = page.locator('[data-action="prompt-project"]');
      if (await chip.isVisible()) await chip.click();
      await page.getByText("Add project", { exact: true }).first().click();
      console.log(await windows("folder-wait"));
      console.log(await windows("folder-type", ["-Path", folder]));
      await seen();
      console.log(await windows("folder-ok"));
    },
    // The window's own close button. EF then stays in the tray by design (system-tray.ts: builds keep running), so
    // the program does not end: only the window goes away.
    async closeWindow() {
      console.log(await windows("close"));
      const end = Date.now() + 20_000;
      while (Date.now() < end) {
        const count = await windows("window-count");
        if (count === "not running") throw new Error("closing the window ended EF: it should stay in the tray");
        if (count === "0") return true;
        await sleep(1000);
      }
      throw new Error("the window did not close");
    },
    // Opening EF again while it is in the tray, as a person does from the Start menu.
    async openAgain() {
      spawn(exe, [], { stdio: "ignore" });
      const end = Date.now() + 30_000;
      while (Date.now() < end) {
        if (Number(await windows("window-count")) > 0) return;
        await sleep(1000);
      }
      throw new Error("opening EF again did not bring its window back");
    },
    // Every program of the app ends, so that the next start has only what is on the disk.
    async endAll() {
      console.log(await windows("stop-all", ["-Path", exe]));
    },
    stop() {
      // Only the process this test started, with its children.
      if (child && child.exitCode === null) {
        try {
          execFileSync("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
        } catch {
          // already gone
        }
      }
    },
  };
}

function dev({ port, out, projectDir }) {
  const desktop = path.join(repo, "opencode/packages/desktop");
  const cli = path.join(repo, "opencode/packages/cli/dist/cli-linux-x64");
  const profile = path.join(out, "..", "walk-profile");
  const folder = (name) => {
    const dir = path.join(profile, name);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  };
  let child;
  let starts = 0;
  const env = () => {
    // Nothing of this computer's own sign-ins may reach the app: it must have the test's AI only.
    const clean = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(ANTHROPIC|OPENAI|GEMINI|GOOGLE|AWS|CLAUDE|CCR|CLOUDSDK|GH_|GITHUB_)/i.test(name)));
    const shim = folder("shim/src");
    fs.writeFileSync(
      path.join(shim, "index.ts"),
      `import { spawn } from "node:child_process";\nconst at = process.argv.indexOf("src/index.ts");\nconst child = spawn(${JSON.stringify(path.join(cli, "bin/ef-cli"))}, process.argv.slice(at >= 0 ? at + 1 : 2), { stdio: "inherit" });\nchild.on("exit", (code) => process.exit(code ?? 1));\n`,
    );
    const service = JSON.stringify({ port: port + 1 });
    fs.writeFileSync(path.join(folder("config/ef-harness"), "service.json"), service);
    fs.writeFileSync(path.join(folder("config/ef-harness"), "service-local.json"), service);
    const settings = path.join(folder("userdata"), "opencode.settings");
    if (!fs.existsSync(settings)) fs.writeFileSync(settings, JSON.stringify({ firstLaunchOnboardingComplete: true, keepServiceRunning: false, backgroundNoticeShown: true }));
    folder("data/ef-harness");
    return {
      ...clean,
      XDG_DATA_HOME: folder("data"),
      XDG_CACHE_HOME: folder("cache"),
      XDG_CONFIG_HOME: folder("config"),
      XDG_STATE_HOME: folder("state"),
      OPENCODE_CONFIG_DIR: folder("config/ef-harness"),
      OPENCODE_DB: path.join(profile, "data/ef-harness/opencode.db"),
      OPENCODE_TEST_HOME: folder("home"),
      OPENCODE_DESKTOP_REMOTE_DEBUGGING_PORT: String(port),
      OPENCODE_DISABLE_AUTOUPDATE: "1",
      OPENCODE_DISABLE_CHANNEL_DB: "0",
      OPENCODE_DESKTOP_SERVER_CHANNEL: "built",
      OPENCODE_DESKTOP_ISOLATED_SERVER: "0",
      OPENCODE_VERSION: JSON.parse(fs.readFileSync(path.join(cli, "package.json"), "utf8")).version,
      OPENCODE_DESKTOP_USER_DATA: folder("userdata"),
      OPENCODE_DESKTOP_CLI_DEV: path.join(profile, "shim"),
      EF_HARNESS_PLUGIN_DIR: path.join(repo, "apps/opencode-plugin"),
      EF_HARNESS_RENDERER_DIR: path.join(repo, "apps/renderer/dist"),
      EF_HARNESS_PROFILE: folder("ef-profile"),
      EF_HARNESS_PIPE: path.join(profile, "h.sock"),
      EF_HARNESS_NODE: process.execPath,
      // The key store is Windows' own; on Linux the tests use a stand-in for it.
      EF_HARNESS_TEST_PLAINTEXT_VAULT: "1",
    };
  };
  const stopAll = () => {
    // Only what this test started: each such process carries the walk's own data folder in its environment.
    const mine = `XDG_DATA_HOME=${path.join(profile, "data")}\0`;
    for (const pid of fs.readdirSync("/proc").filter((name) => /^\d+$/.test(name))) {
      try {
        if (`${fs.readFileSync(`/proc/${pid}/environ`, "latin1")}`.includes(mine)) process.kill(Number(pid), "SIGKILL");
      } catch {
        // not ours to read, or gone
      }
    }
  };
  return {
    start(overridePort = port) {
      const log = fs.openSync(path.join(out, "app-output.log"), "a");
      const root = process.getuid?.() === 0 ? ["--no-sandbox"] : [];
      child = spawn(path.join(desktop, "node_modules/electron/dist/electron"), [...root, ".", ...(starts++ === 0 ? ["--project", projectDir] : [])], {
        cwd: desktop,
        env: { ...env(), OPENCODE_DESKTOP_REMOTE_DEBUGGING_PORT: String(overridePort) },
        stdio: ["ignore", log, log],
      });
    },
    async frameWindow(page) {
      await page.setViewportSize?.({ width: 1280, height: 800 });
    },
    async picture(page, file) {
      const at = await page.evaluate(() => [window.screenX, window.screenY]);
      await run("import", ["-window", "root", "-crop", `1280x800+${String(at[0])}+${String(at[1])}`, "+repage", file]);
    },
    async chooseFolder(page) {
      // X has no way to fill the system's folder window here, so the folder is given at start, as `ef <folder>` does.
      await page.getByRole("button", { name: "Open project", exact: true }).click({ timeout: 90_000 });
    },
    // Linux has no tray here: only the full restart is tried.
    async closeWindow() {
      return false;
    },
    async openAgain() {},
    async endAll() {
      stopAll();
      await sleep(3000);
      fs.rmSync(path.join(profile, "ef-profile", "global.db.lock"), { force: true });
    },
    stop: stopAll,
  };
}
