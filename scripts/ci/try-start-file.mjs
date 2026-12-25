// Tries the start file of a new app as a person would, without one: start, use, start again, move the folder, start.
// On Windows it runs "Start my app.cmd", elsewhere start-my-app.sh. Needs the built planner package and the internet.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const windows = process.platform === "win32";
const base = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP ?? os.tmpdir(), "ef-start-"));
const first = path.join(base, "My app & Müller");
const moved = path.join(base, "Moved app ü");

const made = spawnSync(process.execPath, [path.join(here, "make-starter-app.mjs"), first], { stdio: "inherit" });
if (made.status !== 0) process.exit(1);

// A person has Node.js and no pnpm: folders that only hold pnpm are left out of the search path.
const has = (dir, names) => names.some((name) => fs.existsSync(path.join(dir, name)));
const env = { ...process.env, EF_START_NO_BROWSER: "1", EF_START_UNATTENDED: "1" };
const pathName = Object.keys(env).find((name) => name.toUpperCase() === "PATH") ?? "PATH";
env[pathName] = (env[pathName] ?? "")
  .split(path.delimiter)
  .filter((dir) => !(has(dir, ["pnpm", "pnpm.cmd", "pnpm.exe"]) && !has(dir, ["node", "node.exe"])))
  .join(path.delimiter);

const running = new Set();

/** Runs the start file the way a double click does, from another folder, and resolves when it names the address. */
function start(folder) {
  const child = windows
    ? spawn(env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", `""${path.join(folder, "Start my app.cmd")}""`], { cwd: base, env, windowsVerbatimArguments: true })
    : spawn("sh", [path.join(folder, "start-my-app.sh")], { cwd: base, env });
  running.add(child);
  return new Promise((resolve, reject) => {
    let said = "";
    const timer = setTimeout(() => reject(new Error(`no address after 8 minutes:\n${said}`)), 8 * 60_000);
    const done = () => {
      clearTimeout(timer);
      resolve({ child, said, url: /http:\/\/127\.0\.0\.1:\d+\//.exec(said)?.[0] ?? "" });
    };
    const read = (chunk) => {
      process.stdout.write(chunk);
      said += chunk.toString("utf8");
      if (said.includes("Ctrl+C.")) done();
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.on("error", reject);
    child.on("close", () => (running.delete(child), done()));
  });
}

function end(child) {
  if (child.exitCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    child.once("close", resolve);
    if (windows) spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore" });
    else child.kill();
  });
}

function check(ok, what) {
  if (!ok) throw new Error(`FAILED: ${what}`);
  console.log(`ok: ${what}`);
}

const note = "Bread for Friday, Müller";
const notes = async (url) => (await (await fetch(`${url}api/notes`)).json()).data.map((row) => row.text);

async function main() {
  const one = await start(first);
  check(one.url !== "", "the start file installed, built and started the app");
  const page = await fetch(one.url);
  check(page.status === 200 && (await page.text()).includes('<div id="root">'), "the page answers");
  const saved = await fetch(`${one.url}api/notes`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: note }) });
  check(saved.status === 201, "something was saved");

  const again = await start(first);
  check(again.said.includes(`already running: ${one.url}`), "a second start opens the running app");
  await end(one.child);

  const restarted = await start(first);
  check(restarted.url !== "" && !restarted.said.includes("Installing"), "it starts again without installing");
  check((await notes(restarted.url)).includes(note), "the saved data is still there after a restart");
  await end(restarted.child);

  // Another program holds the port.
  const port = Number(new URL(restarted.url).port);
  const blocker = net.createServer();
  await new Promise((resolve) => blocker.listen(port, "127.0.0.1", resolve));
  fs.renameSync(first, moved);
  const after = await start(moved);
  check(after.said.includes(`Port ${port} is used by another program`), "a taken port is said in words and the next one is used");
  check(after.url !== "" && (await notes(after.url)).includes(note), "it works after the folder was moved, with its data");
  await end(after.child);
  blocker.close();
}

try {
  await main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await Promise.all([...running].map(end));
}
