// covers: AREA-PLAN — a built app starts from its start file, in a folder with spaces and other letters, also after a move
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { tempDir } from "@ef-harness/test-kit/temp.js";
import { appFiles, START_CMD, START_SH } from "../../src/phase0/index.js";

const windows = process.platform === "win32";
const running: ChildProcess[] = [];

/** A stand-in for Vite: builds a page that says which folder it came from, and serves it on the port it is given. */
const FAKE_VITE = `
const fs = require("node:fs");
const [command, ...args] = process.argv.slice(2);
if (command === "build") { fs.mkdirSync("dist", { recursive: true }); fs.writeFileSync("dist/index.html", "built in " + process.cwd()); }
else require("node:http").createServer((q, r) => r.end(fs.readFileSync("dist/index.html"))).listen(Number(args[args.indexOf("--port") + 1]), args[args.indexOf("--host") + 1]);
`;

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

function makeApp(folder: string, port: number): void {
  const write = (file: string, text: string): void => {
    fs.mkdirSync(path.dirname(path.join(folder, file)), { recursive: true });
    fs.writeFileSync(path.join(folder, file), text);
  };
  write("package.json", JSON.stringify({ name: "app", private: true, scripts: { start: `vite build && vite preview --host 127.0.0.1 --port ${port}` }, devDependencies: { vite: "file:./fake-vite" } }));
  // A local package, so that the first start installs it without the internet.
  write("fake-vite/package.json", JSON.stringify({ name: "vite", version: "1.0.0" }));
  write("fake-vite/bin/vite.js", FAKE_VITE);
  write("index.html", "<!doctype html>");
  for (const [file, text] of Object.entries(appFiles({ othersCanOpen: false, database: false }))) write(file, text);
}

/** Starts the app as a person does; resolves with what the window says once it names an address or closes. */
function start(folder: string): Promise<{ readonly said: string; readonly url: string }> {
  const [command, args] = windows ? [process.env["ComSpec"] ?? "cmd.exe", ["/d", "/c", START_CMD]] : ["sh", [path.join(folder, START_SH)]];
  const child = spawn(command, args, { cwd: windows ? folder : path.dirname(folder), env: { ...process.env, EF_START_NO_BROWSER: "1", EF_START_UNATTENDED: "1" }, windowsHide: true });
  running.push(child);
  return new Promise((resolve, reject) => {
    let said = "";
    const done = (): void => resolve({ said, url: /http:\/\/127\.0\.0\.1:\d+\//.exec(said)?.[0] ?? "" });
    const read = (chunk: Buffer): void => {
      said += chunk.toString("utf8");
      if (/The app is running: \S+/.test(said) && said.includes("Ctrl+C")) done();
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.on("error", reject);
    child.on("close", done);
  });
}

function end(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    child.once("close", () => resolve());
    if (windows) spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"]);
    else child.kill();
  });
}

afterEach(async () => {
  await Promise.all(running.splice(0).map(end));
});

describe("the start file", () => {
  it("builds and serves, opens what is already running, takes another port when one is taken, and works after a move", async () => {
    const base = tempDir("ef-start");
    const first = path.join(base, "My app & Müller's (1)");
    const port = await freePort();
    makeApp(first, port);

    const one = await start(first);
    expect(one.url, one.said).toBe(`http://127.0.0.1:${port}/`);
    expect(await (await fetch(one.url)).text()).toContain("Müller");
    expect(one.said).toContain("To stop the app, close this window or press Ctrl+C.");

    const again = await start(first);
    expect(again.said).toContain(`already running: ${one.url}`);

    const second = path.join(base, "second");
    makeApp(second, port);
    const two = await start(second);
    expect(two.said).toContain(`Port ${port} is used by another program`);
    expect(await (await fetch(two.url)).text()).toContain("second");

    await Promise.all(running.splice(0).map(end));
    const moved = path.join(base, "moved ü");
    fs.renameSync(first, moved);
    const after = await start(moved);
    expect(await (await fetch(after.url)).text(), after.said).toContain("moved");
  }, 30_000);

  it("installs again when its packages point outside the folder, and leaves what they pointed at alone", async () => {
    const base = tempDir("ef-start-link");
    const folder = path.join(base, "app");
    makeApp(folder, await freePort());
    const outside = path.join(base, "outside");
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, "package.json"), "{}");
    fs.mkdirSync(path.join(folder, "node_modules"));
    // A junction on Windows, which needs no special right there.
    fs.symlinkSync(outside, path.join(folder, "node_modules", "vite"), "junction");

    const one = await start(folder);
    expect(one.url, one.said).not.toBe("");
    expect(one.said).toContain("Installing");
    expect(fs.readdirSync(outside)).toEqual(["package.json"]);
  }, 30_000);

  it.skipIf(windows)("says in plain words where to get Node.js when there is none", async () => {
    const folder = path.join(tempDir("ef-start-nonode"), "app");
    makeApp(folder, 3000);
    const tools = path.join(path.dirname(folder), "tools");
    fs.mkdirSync(tools);
    fs.symlinkSync("/usr/bin/dirname", path.join(tools, "dirname"));
    const child = spawn("/bin/sh", [path.join(folder, START_SH)], { env: { PATH: tools } });
    let said = "";
    child.stdout.on("data", (chunk: Buffer) => (said += chunk.toString("utf8")));
    const code = await new Promise((resolve) => child.on("close", resolve));
    expect(code).toBe(1);
    expect(said).toContain("Get it at https://nodejs.org");
  });
});
