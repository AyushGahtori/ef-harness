/**
 * The files every app EF builds has for the person who uses it: something to double click, and one page that says where
 * things are. EF writes them by code and owns them. Each carries a check value of its own text, so EF can tell its own
 * untouched file from one the person wrote or changed, which it never overwrites.
 */
import { createHash } from "node:crypto";
import { NODE_NEEDED } from "@ef-harness/shared-contracts";

export const START_CMD = "Start my app.cmd";
export const START_SH = "start-my-app.sh";
export const START_SCRIPT = "start-my-app.mjs";
export const READ_ME = "READ ME FIRST.md";
export const APP_FILES: readonly string[] = [START_CMD, START_SH, START_SCRIPT, READ_ME];

const MARK = /^(?:rem|#|\/\/|<!--) EF file, check value ([0-9a-f]{16})(?: -->)?\n/m;

const checkValue = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 16);

/** Whether this is a file EF wrote that nobody has changed since. Line endings do not count. */
export function isUntouchedAppFile(content: string): boolean {
  const text = content.replaceAll("\r\n", "\n");
  const found = MARK.exec(text);
  return found !== null && checkValue(text.slice(0, found.index) + text.slice(found.index + found[0].length)) === found[1];
}

/** Puts the mark after the first `after` lines of the text; a negative number counts from the end. */
function marked(text: string, after: number, open: string, close = ""): string {
  const lines = text.split("\n");
  lines.splice(after, 0, `${open} EF file, check value ${checkValue(text)}${close}`);
  return lines.join("\n");
}

const VERSION = NODE_NEEDED.join(".");
const NEED_NODE = `This app needs Node.js ${VERSION} or newer. Get it at https://nodejs.org, install it, then start this file again.`;
/** One line of Node that an old Node can read too: it ends with 0 when this Node is new enough. */
const NODE_TEST = `var v=process.versions.node.split('.');process.exit(v[0]>${NODE_NEEDED[0]}||(v[0]==${NODE_NEEDED[0]}&&v[1]>=${NODE_NEEDED[1]})?0:1)`;

/** Plain ASCII: cmd.exe reads the file in the computer's own code page. The folder's name never appears in it. */
const CMD_SOURCE = `@echo off
setlocal DisableDelayedExpansion
rem Do not take a program from this folder for one that is installed on the computer.
set "NoDefaultCurrentDirectoryInExePath=1"
pushd "%~dp0"
if errorlevel 1 goto failed
where node >nul 2>nul
if errorlevel 1 goto nonode
node -e "${NODE_TEST}"
if errorlevel 1 goto nonode
node ${START_SCRIPT}
if errorlevel 1 goto failed
exit /b 0
:nonode
echo ${NEED_NODE}
:failed
if not defined EF_START_UNATTENDED pause
exit /b 1
`;

const SH_SOURCE = `#!/bin/sh
cd -- "$(dirname -- "$0")" || exit 1
if ! command -v node >/dev/null 2>&1 || ! node -e "${NODE_TEST}"; then
  echo "${NEED_NODE}"
  exit 1
fi
exec node ./${START_SCRIPT}
`;

/** Runs on the person's computer with nothing but Node.js, so it is plain JavaScript and imports only Node itself. */
const SCRIPT_SOURCE = `// Starts this app: installs what it needs, builds it, serves it and opens the browser.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const folder = fs.realpathSync.native(path.dirname(fileURLToPath(import.meta.url)));
process.chdir(folder);
const windows = process.platform === "win32";
process.env.NoDefaultCurrentDirectoryInExePath = "1";
process.env.COREPACK_ENABLE_DOWNLOAD_PROMPT = "0";
process.env.npm_config_update_notifier = "false";

const say = (line) => console.log(line);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function stop(line) {
  say("");
  say(line);
  process.exit(1);
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function openBrowser(url) {
  if (process.env.EF_START_NO_BROWSER) return;
  const command = windows ? "explorer.exe" : process.platform === "darwin" ? "open" : "xdg-open";
  const child = spawn(command, [url], { stdio: "ignore", detached: true });
  child.on("error", () => say("Open this address in your browser: " + url));
  child.unref();
}

// One start per folder: the first one holds this name while it runs and tells later ones its address.
const key = createHash("sha256").update(windows ? folder.toLowerCase() : folder).digest("hex").slice(0, 16);
const channel = windows ? "\\\\\\\\.\\\\pipe\\\\ef-app-" + key : path.join(os.tmpdir(), "ef-app-" + key + ".sock");
let address = "";

function askRunning() {
  return new Promise((resolve) => {
    const socket = net.connect(channel);
    let text = "";
    socket.on("data", (part) => (text += part));
    socket.on("end", () => resolve(text));
    socket.on("error", () => resolve(null));
    socket.setTimeout(3000, () => (socket.destroy(), resolve(text)));
  });
}

function hold() {
  return new Promise((resolve) => {
    const server = net.createServer((socket) => socket.end(address));
    server.once("error", () => resolve(false));
    server.listen(channel, () => resolve(true));
    server.unref();
  });
}

async function onlyOne() {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (await hold()) return;
    const answer = await askRunning();
    if (answer !== null) {
      if (answer === "") say("This app is already starting in another window.");
      else {
        say("This app is already running: " + answer);
        openBrowser(answer);
      }
      process.exit(0);
    }
    // Left over from a start that was cut off.
    if (!windows) fs.rmSync(channel, { force: true });
  }
}

const pkg = readJson("package.json") || {};
const scripts = pkg.scripts || {};
const wanted = Object.assign({}, pkg.dependencies, pkg.devDependencies);
const startLine = scripts.start || "";

function serverFile() {
  return ["src/server.ts", "src/server.js", "src/server.mjs", "server.js", "server.mjs"].find(
    (file) => fs.existsSync(file) && /\\b(?:listen|createServer)\\s*\\(/.test(fs.readFileSync(file, "utf8")),
  );
}

function kindOfApp() {
  if (wanted.vite && fs.existsSync("index.html") && (startLine === "" || startLine.includes("vite preview"))) return "vite";
  if (startLine !== "") return "script";
  if (serverFile()) return "server";
  if (fs.existsSync("index.html")) return "pages";
  return null;
}

/** Whether every package the app names is here, inside this folder. After a move or a copy it may point elsewhere. */
function packageState() {
  let missing = false;
  for (const name of Object.keys(wanted)) {
    try {
      const real = fs.realpathSync.native(path.join("node_modules", name, "package.json"));
      if (path.relative(folder, real).startsWith("..") || path.isAbsolute(path.relative(folder, real))) return "elsewhere";
    } catch {
      missing = true;
    }
  }
  return missing ? "missing" : "here";
}

const STAMP = path.join("node_modules", ".ef-packages");

/** Removes a folder of this app. A link is removed as a link and never followed, so nothing outside is touched. */
function remove(entry) {
  if (!fs.lstatSync(entry).isDirectory()) return fs.unlinkSync(entry);
  for (const name of fs.readdirSync(entry)) remove(path.join(entry, name));
  fs.rmdirSync(entry);
}

function packageStamp() {
  const hash = createHash("sha256").update(process.platform + " " + process.arch);
  for (const file of ["package.json", "pnpm-lock.yaml", "package-lock.json"]) {
    if (fs.existsSync(file)) hash.update(fs.readFileSync(file, "utf8").replaceAll("\\r\\n", "\\n"));
  }
  return hash.digest("hex");
}

function has(program) {
  return spawnSync(program + " --version", { shell: true, stdio: "ignore" }).status === 0;
}

function install() {
  if (Object.keys(wanted).length === 0) return;
  const state = packageState();
  const before = fs.existsSync(STAMP) ? fs.readFileSync(STAMP, "utf8") : null;
  if (state === "here" && (before === null || before === packageStamp())) return;
  if (state === "elsewhere") remove("node_modules");
  say("Installing what the app needs. The first time this takes some minutes and needs the internet.");
  const npm = fs.existsSync("package-lock.json");
  const line = npm
    ? "npm install --ignore-scripts --no-audit --no-fund"
    : (has("pnpm") ? "pnpm" : "npm exec --yes pnpm@10 --") + " install --ignore-scripts --ignore-workspace";
  const done = spawnSync(line, { shell: true, stdio: "inherit" });
  if (done.status !== 0 || packageState() !== "here") {
    stop("The app's packages could not be installed. Check that this computer has internet, then start again.");
  }
  fs.writeFileSync(STAMP, packageStamp());
}

const vite = path.join("node_modules", "vite", "bin", "vite.js");

function sourceStamp() {
  const hash = createHash("sha256").update(folder);
  const visit = (entry) => {
    let info;
    try {
      info = fs.statSync(entry);
    } catch {
      return;
    }
    if (info.isDirectory()) for (const name of fs.readdirSync(entry).sort()) visit(path.join(entry, name));
    else hash.update(entry + " " + info.size + " " + Math.round(info.mtimeMs) + "\\n");
  };
  ["src", "public", "index.html", "package.json", "vite.config.ts", "vite.config.js", "tsconfig.json"].forEach(visit);
  return hash.digest("hex");
}

function build() {
  const mark = path.join("dist", ".ef-built");
  const stamp = sourceStamp();
  if (fs.existsSync(path.join("dist", "index.html")) && fs.existsSync(mark) && fs.readFileSync(mark, "utf8") === stamp) return;
  say("Building the app.");
  const done = spawnSync(process.execPath, [vite, "build"], { stdio: "inherit" });
  if (done.status !== 0) stop("The app could not be built. Your data was not touched. Open this folder in EF and ask it to make the app start.");
  fs.writeFileSync(mark, stamp);
}

function connects(port, host) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host });
    const done = (value) => (socket.destroy(), resolve(value));
    socket.setTimeout(500, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

function canListen(port, host) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", () => resolve(false));
    server.listen(port, host, () => server.close(() => resolve(true)));
  });
}

async function freePort(first, host) {
  for (let port = first; port < first + 50; port += 1) {
    if (!(await connects(port, "127.0.0.1")) && !(await connects(port, "::1")) && (await canListen(port, host))) return port;
  }
  stop("No free port was found. Close other programs, or restart the computer, then start again.");
}

/** A plain page: the files of this folder, without the private ones, for this computer only. */
function servePages(port) {
  const types = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".mjs": "text/javascript", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".ico": "image/x-icon" };
  return http
    .createServer((request, response) => {
      let name = "/";
      try {
        name = decodeURIComponent((request.url || "/").split(/[?#]/)[0]);
      } catch {
        name = "/";
      }
      const file = path.join(folder, path.normalize(name), name.endsWith("/") ? "index.html" : "");
      const inside = path.relative(folder, file);
      const hidden = inside.split(/[\\\\/]/).some((part) => part.startsWith(".") || /^(?:db|node_modules)$/i.test(part) || /\\.(?:sqlite|db)/i.test(part) || /~\\d|[. ]$|:/.test(part));
      if (hidden || path.isAbsolute(inside) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
        response.writeHead(404);
        response.end("Not found");
        return;
      }
      response.writeHead(200, { "content-type": types[path.extname(file)] || "application/octet-stream" });
      fs.createReadStream(file).pipe(response);
    })
    .listen(port, "127.0.0.1");
}

function answers(url) {
  return new Promise((resolve) => {
    const request = http.get(url, (response) => (response.resume(), resolve(true)));
    request.on("error", () => resolve(false));
    request.setTimeout(3000, () => (request.destroy(), resolve(false)));
  });
}

async function main() {
  await onlyOne();
  const kind = kindOfApp();
  if (kind === null) stop("This app has nothing to start yet. Open this folder in EF and ask it to make the app start.");
  if (kind !== "pages") install();
  if (kind === "vite") build();

  const host = /--host[ =]0\\.0\\.0\\.0/.test(startLine) ? "0.0.0.0" : "127.0.0.1";
  const named = /--port[ =](\\d+)/.exec(startLine);
  const first = named ? Number(named[1]) : 3000;
  const port = await freePort(first, host);
  if (port !== first) say("Port " + first + " is used by another program, so the app uses port " + port + ".");

  let child = null;
  if (kind === "pages") servePages(port);
  else {
    const env = Object.assign({}, process.env, { PORT: String(port) });
    if (kind === "vite") child = spawn(process.execPath, [vite, "preview", "--host", host, "--port", String(port), "--strictPort"], { stdio: ["ignore", "ignore", "inherit"], env });
    else if (kind === "server") child = spawn(process.execPath, [serverFile()], { stdio: "inherit", env });
    else child = spawn((fs.existsSync("package-lock.json") || !has("pnpm") ? "npm" : "pnpm") + " run start", { shell: true, stdio: "inherit", env });
    child.on("error", () => stop("The app could not be started."));
    child.on("exit", () => stop("The app stopped. The lines above say why."));
  }
  const end = () => {
    if (child) {
      child.removeAllListeners("exit");
      if (windows) spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore" });
      else child.kill();
    }
    process.exit(0);
  };
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"]) process.on(signal, end);

  const url = "http://127.0.0.1:" + port + "/";
  const deadline = Date.now() + 180000;
  while (!(await answers(url))) {
    if (Date.now() > deadline) {
      say("The app did not answer in 3 minutes.");
      end();
    }
    await wait(300);
  }
  address = url;
  say("");
  say("The app is running: " + url);
  if (host === "0.0.0.0") {
    for (const list of Object.values(os.networkInterfaces())) {
      for (const one of list || []) {
        if (one.family === "IPv4" && !one.internal) say("On other devices on the same Wi-Fi: http://" + one.address + ":" + port + "/");
      }
    }
  }
  say("To stop the app, close this window or press Ctrl+C.");
  openBrowser(url);
}

main().catch((error) => stop("The app could not be started: " + error.message));
`;

/** What the page may say, all read from the app itself. */
export interface AppFacts {
  /** The app's start line listens for other devices. */
  readonly othersCanOpen: boolean;
  /** The app has its one database file. */
  readonly database: boolean;
}

function readMe(facts: AppFacts): string {
  const data = facts.database
    ? [
        "What you save is in the file `db/app.sqlite` in this folder. It appears once you have used the app.",
        "",
        "- To keep a copy: stop the app, then copy every file in the `db` folder whose name starts with `app.sqlite`.",
        "- To bring a copy back: stop the app, delete those files, put your copies there, then start the app.",
        "- Nobody makes copies for you. If this computer breaks, only your own copy helps.",
      ]
    : ["This app has no data file in this folder."];
  return [
    "# Read me first",
    "",
    "This app runs on your own computer. It was built with EF.",
    "",
    "## Start it",
    "",
    "- Windows: double click `Start my app.cmd`.",
    "- Linux or macOS: open a terminal in this folder and type `sh start-my-app.sh`.",
    "",
    `It needs Node.js ${VERSION} or newer, from https://nodejs.org. The first start may need the internet and some minutes to install what the app needs. Then your browser opens.`,
    "",
    "To stop the app, close that window or press Ctrl+C.",
    "",
    "## The address",
    "",
    "On this computer: http://127.0.0.1:3000/",
    "If another program uses that port, the start window shows the address the app uses instead.",
    "",
    ...(facts.othersCanOpen
      ? [
          "Other devices on the same Wi-Fi can open it too: the start window shows their address. This works while the app is running. If Windows asks about network access, allow it for private networks.",
        ]
      : ["Only this computer can open it."]),
    "",
    "## Your data",
    "",
    ...data,
    "",
    "## Change the app",
    "",
    "Open this folder in EF and say what should be different. When EF is done, choose \"Put it in my folder\". Then stop the app and start it again.",
    "",
  ].join("\n");
}

/** The files and their content, as EF writes them now. */
export function appFiles(facts: AppFacts): Readonly<Record<string, string>> {
  return {
    // cmd.exe wants its own line endings.
    [START_CMD]: marked(CMD_SOURCE, 1, "rem").replaceAll("\n", "\r\n"),
    [START_SH]: marked(SH_SOURCE, 1, "#"),
    [START_SCRIPT]: marked(SCRIPT_SOURCE, 0, "//"),
    // The mark is the last line: an editor that shows it as it is must not greet the reader with it.
    [READ_ME]: marked(readMe(facts), -1, "<!--", " -->"),
  };
}
