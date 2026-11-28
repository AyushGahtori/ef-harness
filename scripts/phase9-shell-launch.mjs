import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(path.join(root, "package.json"));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "ef-phase9-"));
const pipe = path.join(profile, "harnessd.sock");
const electron = require("electron");
const playwright = require("playwright");

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
delete env.NODE_OPTIONS;
env.EF_HARNESS_PROFILE = profile;
env.EF_HARNESS_PIPE = pipe;
env.EF_HARNESS_APP_VERSION = "0.0.0";
env.EF_HARNESS_APP_NAME = "EF Harness Phase 9";
env.EF_HARNESS_SIM_TASK = "0";
env.EF_HARNESS_IDLE_MS = "120000";
env.EF_HARNESS_SURFACE = "shell";

const fatal = [];
const app = await playwright._electron.launch({
  executablePath: electron,
  args: [path.join(root, "apps", "desktop", "dist", "bootstrap", "electron-entry.js")],
  env,
  timeout: 60_000,
});
const watch = (page) => {
  page.on("pageerror", (error) => {
    fatal.push(error instanceof Error ? error.message : String(error));
  });
  page.on("console", (message) => {
    if (message.type() === "error") fatal.push(message.text());
  });
};
for (const page of app.windows()) watch(page);
app.on("window", watch);

try {
  const page = await waitForShell(app);
  const proof = await page.evaluate(`(() => {
    const shell = document.querySelector("#single-app-shell");
    const surfaces = [
      "discovery",
      "canvas",
      "board-cockpit",
      "worker-inspector",
      "calm-inbox",
      "office-view",
      "app-preview",
      "connections",
      "diagnostics",
    ];
    return {
      shell: Boolean(shell),
      rpcSent: shell ? shell.dataset.rpcSent || "" : "",
      snapshot: shell ? shell.dataset.snapshot || "" : "",
      subscribe: shell ? shell.dataset.subscribe || "" : "",
      surfaces: Object.fromEntries(surfaces.map((name) => [name, Boolean(document.querySelector('[data-surface="' + name + '"]'))])),
    };
  })()`);
  const logPath = path.join(profile, "logs", "pipe-client.log");
  const log = fs.existsSync(logPath) ? fs.readFileSync(logPath, "utf8") : "";
  const bundle = fs.readFileSync(path.join(root, "apps", "renderer", "dist", "app", "app.js"), "utf8");
  const nodeImport = /\bfrom\s+["']node:|\brequire\(\s*["']node:|import\s*\(\s*["']node:/.test(bundle);
  const report = {
    profile,
    pipe,
    proof,
    logHasHello: log.includes("rpc session.hello"),
    logHasSnapshot: log.includes("rpc snapshot.get"),
    logHasSubscribe: log.includes("rpc events.subscribe"),
    nodeImport,
    fatal,
  };
  const ok =
    proof.shell === true &&
    proof.rpcSent.includes("snapshot.get") &&
    proof.rpcSent.includes("events.subscribe") &&
    proof.snapshot === "ok" &&
    (proof.subscribe === "live" || proof.subscribe === "resync_required") &&
    Object.values(proof.surfaces).every(Boolean) &&
    report.logHasHello &&
    report.logHasSnapshot &&
    report.logHasSubscribe &&
    nodeImport === false &&
    fatal.length === 0;
  console.log(JSON.stringify(report, null, 2));
  if (!ok) process.exitCode = 1;
} finally {
  const closed = app.close().catch(() => undefined);
  await Promise.race([closed, delay(4_000)]);
  try {
    app.process().kill("SIGKILL");
  } catch {
    // The desktop process already exited.
  }
  await shutdownDaemon(profile);
}

async function waitForShell(electronApp) {
  const deadline = Date.now() + 45_000;
  let last = "";
  while (Date.now() < deadline) {
    for (const page of electronApp.windows()) {
      try {
        const count = await page.locator("#single-app-shell").count();
        if (count > 0) {
          await page.waitForFunction(
            () => {
              const shell = document.querySelector("#single-app-shell");
              if (!(shell instanceof HTMLElement)) return false;
              return shell.dataset.snapshot === "ok" && (shell.dataset.subscribe === "live" || shell.dataset.subscribe === "resync_required");
            },
            undefined,
            { timeout: 20_000 },
          );
          return page;
        }
      } catch (error) {
        last = error instanceof Error ? error.message : String(error);
      }
    }
    await delay(200);
  }
  throw new Error(`SingleAppShell did not render; last=${last}; profile=${profile}`);
}

async function shutdownDaemon(profileDir) {
  const readyPath = path.join(profileDir, "harnessd.ready.json");
  if (!fs.existsSync(readyPath)) return;
  const ready = JSON.parse(fs.readFileSync(readyPath, "utf8"));
  const pid = Number(ready.pid ?? 0);
  if (!Number.isInteger(pid) || pid <= 0) return;
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    return;
  }
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0);
    } catch {
      return;
    }
    await delay(100);
  }
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    return;
  }
}

function delay(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
