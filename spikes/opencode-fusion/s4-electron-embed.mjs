// S4: embed the stock OpenCode v2.4.5 web UI in an Electron WebContentsView (the repo's pinned Electron).
// Starts an isolated stock OpenCode server, launches a throwaway Electron shell that loads it into a
// WebContentsView with the Basic-auth credential injected only for that view's session partition, then records
// whether the page loaded, rendered DOM, and could be captured. Nothing here touches the installed EF Harness app.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { makeRecorder, spikeRoot, startOpenCode } from "./lib/opencode-server.mjs";

const rec = makeRecorder("S4");
const repoRoot = path.resolve(spikeRoot, "..", "..");
const requireFromDesktop = createRequire(path.join(repoRoot, "apps", "desktop", "package.json"));
const electronExe = requireFromDesktop("electron");
rec.note("electron executable (repo-pinned, worktree node_modules)", { electronExe });

const oc = await startOpenCode({});
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ef-spike-electron-"));
const outFile = path.join(tmp, "result.json");
const shots = path.join(spikeRoot, "results");
let stderr = "";
try {
  const env = {
    ...process.env,
    EF_S4_URL: oc.base,
    EF_S4_PASSWORD: oc.password,
    EF_S4_OUT: outFile,
    EF_S4_SHOTS: shots,
    EF_S4_USERDATA: path.join(tmp, "userData"),
  };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(electronExe, [path.join(spikeRoot, "probe-electron", "main.cjs")], {
    env,
    stdio: ["ignore", "ignore", "pipe"],
    windowsHide: true,
  });
  child.stderr.on("data", (chunk) => (stderr += chunk));
  const code = await new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.kill();
      resolve("timeout");
    }, 90_000);
    child.on("exit", (exitCode) => {
      clearTimeout(timer);
      resolve(exitCode);
    });
  });
  rec.check("electron probe exited cleanly", code === 0, { code, stderr: stderr.slice(0, 300) });
  if (fs.existsSync(outFile + ".progress"))
    rec.note(
      "probe progress",
      fs
        .readFileSync(outFile + ".progress", "utf8")
        .trim()
        .split(/\r?\n/),
    );
  const result = fs.existsSync(outFile) ? JSON.parse(fs.readFileSync(outFile, "utf8")) : undefined;
  rec.check("probe wrote a result", Boolean(result));
  if (result) {
    rec.note("electron/chromium", { electron: result.electron, chrome: result.chrome });
    rec.check(
      "OpenCode UI loaded into a WebContentsView without load errors",
      result.steps?.load && result.steps.load.loadErrors.length === 0,
      result.steps?.load,
    );
    rec.check(
      "embedded page rendered a DOM (not blank)",
      Boolean(result.steps?.dom) &&
        (result.steps.dom.rootChildren > 0 || result.steps.dom.bodyText.length > 0),
      result.steps?.dom,
    );
    rec.check(
      "our preload runs on the stock OpenCode page and a MessagePort round-trips main <-> preload",
      result.steps?.preload?.exposedToStockPage === true &&
        result.steps.preload.portEcho?.echo?.ping === 1,
      result.steps?.preload,
    );
    rec.check("shell content independent of the embedded view", result.steps?.shellIntact === true);
    rec.check(
      "view bounds follow resize",
      result.steps?.resize?.width === 1000 && result.steps?.resize?.height === 660,
      result.steps?.resize,
    );
    rec.check(
      "embedded view uses its own session partition",
      result.steps?.partitionIsolation?.defaultSessionSameAsOpenCode === false,
      result.steps?.partitionIsolation,
    );
    rec.check(
      "screenshot of the embedded view captured",
      Boolean(result.steps?.screenshot) && result.steps.screenshot.bytes > 5000,
      result.steps?.screenshot,
    );
    rec.note("auth injection", result.steps?.auth);
    rec.note("console errors in embedded page", result.consoleErrors);
  }
  const final = rec.finish({ opencode: "v2.4.5 stock", detail: result });
  console.log(`\nS4 verdict: ${final.verdict}`);
  process.exitCode = final.verdict === "pass" ? 0 : 1;
} catch (error) {
  rec.check("spike ran to completion", false, String(error?.stack ?? error));
  rec.finish({});
  process.exitCode = 1;
} finally {
  await oc.stop();
  try {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {}
}
