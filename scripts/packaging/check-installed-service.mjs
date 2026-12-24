#!/usr/bin/env node
// Proves the EF service works from the files the installer ships, using nothing from this repository but the pipe
// client: every library it loads by name is found inside the install, it starts, and it reads a folder of code.
// Run it against an installed copy (or one outside the repository), or a missing library is borrowed from here.
//
//   node scripts/packaging/check-installed-service.mjs <resources/harnessd> [--require-tools]
//
// --require-tools  also fails unless the installed Git, npm and pnpm each run (a release)
import { execFileSync, spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runStaged } from "./lib/tools-staging.mjs";

const harnessd = path.resolve(process.argv[2] ?? "");
const node = path.join(harnessd, "node.exe");
const appDir = path.join(harnessd, "app");
if (!fs.existsSync(node)) throw new Error(`No EF service at ${harnessd}`);
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const base = fs.mkdtempSync(path.join(os.tmpdir(), "ef-installed-"));
let failed = false;
const report = (name, ok, detail = "") => {
  failed ||= !ok;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
};

// 1. Libraries, loaded by the shipped Node from the shipped app folder.
const libraries = ["typescript", "playwright", "sharp", "fontkit", "dompurify", "mammoth", "source-map", "yaml", "@parcel/watcher", "@ast-grep/napi", "@ef-harness/git-engine", "pdfjs-dist/package.json"];
const loader = `
  const { createRequire } = require("node:module");
  const path = require("node:path");
  const { pathToFileURL } = require("node:url");
  const from = createRequire(path.resolve("package.json"));
  const inside = path.resolve("..").toLowerCase();
  (async () => {
    for (const name of ${JSON.stringify(libraries)}) {
      try {
        const at = from.resolve(name);
        if (!at.toLowerCase().startsWith(inside)) throw new Error("found outside the install: " + at);
        if (!at.endsWith(".json")) await import(pathToFileURL(at).href);
      } catch (error) {
        console.log(name + " " + String(error.message).split("\\n")[0]);
      }
    }
  })();
`;
const loaded = spawnSync(node, ["-e", loader], { cwd: appDir, encoding: "utf8", timeout: 120_000 });
report("libraries load from the install", loaded.status === 0 && loaded.stdout.trim() === "", loaded.stdout.trim().replaceAll("\n", "; ") || loaded.stderr.slice(-300));

if (process.argv.includes("--require-tools")) {
  for (const tool of ["git", "npm", "pnpm"]) {
    try {
      report(`the shipped ${tool} runs`, true, runStaged(harnessd, tool));
    } catch (error) {
      report(`the shipped ${tool} runs`, false, String(error.message).split("\n")[0]);
    }
  }
}

// 2. Start the service and have it read a small folder of code whose one test fails.
const fixture = path.join(base, "fixture");
fs.mkdirSync(path.join(fixture, "src"), { recursive: true });
fs.mkdirSync(path.join(fixture, "test"));
fs.writeFileSync(path.join(fixture, "src", "totals.js"), "export const total = (rows) => rows.reduce((sum, row) => sum + row, 0);\n");
fs.writeFileSync(
  path.join(fixture, "test", "totals.test.js"),
  'import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { total } from "../src/totals.js";\ntest("rounding", () => assert.equal(total([0.1, 0.2]), 0.3));\n',
);
fs.writeFileSync(path.join(fixture, "package.json"), JSON.stringify({ name: "totals", type: "module", scripts: { test: "node --test" } }));
const git = (...args) => execFileSync("git", ["-c", "user.email=check@example.invalid", "-c", "user.name=check", ...args], { cwd: fixture, stdio: "ignore" });
git("init", "-q", "-b", "main");
git("add", "-A");
git("commit", "-q", "-m", "sample");

const profile = path.join(base, "profile");
const pipe = `\\\\.\\pipe\\ef-installed-${crypto.randomUUID()}`;
const serviceLog = path.join(base, "service.log");
const serviceOut = fs.openSync(serviceLog, "w");
const child = spawn(node, [path.join(appDir, "harnessd-main.js")], { env: { ...process.env, EF_HARNESS_PROFILE: profile, EF_HARNESS_PIPE: pipe }, stdio: ["ignore", serviceOut, serviceOut], windowsHide: true });
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
try {
  const ready = path.join(profile, "harnessd.ready.json");
  for (let i = 0; i < 120 && !fs.existsSync(ready) && child.exitCode === null; i += 1) await sleep(500);
  report("the service starts", fs.existsSync(ready));
  const ipc = await import(pathToFileURL(path.join(repo, "packages/ipc/dist/index.js")).href);
  const client = new ipc.NamedPipeClient({ pipePath: pipe, tokenPath: path.join(profile, "session.token"), clientName: "install-check", clientVersion: "0.0.0", requestTimeoutMs: 120_000, maxRetries: 2 });
  await client.start();
  await client.request("project.create", { workspaceDir: fixture, title: "Install check", inPlace: true, op_id: crypto.randomUUID() });
  // Creating a project reads nothing of the person's files: the read is asked for.
  await client.request("workspace.scan", { path: fixture, op_id: crypto.randomUUID() });
  let xray = null;
  for (let i = 0; i < 40 && !xray; i += 1) {
    await sleep(3000);
    xray = (await client.request("snapshot.get", {}))?.sections?.xray ?? null;
  }
  report("it reads a folder of code", xray !== null);
  report("it runs that code's tests", JSON.stringify(xray).includes('"broken_test"'));
  if (failed) console.log(`what was read: ${JSON.stringify(xray).slice(0, 4000)}`);
  await client.close?.();
} catch (error) {
  report("the service answers", false, String(error.message).split("\n")[0]);
} finally {
  if (child.exitCode === null) spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true });
  await sleep(2000);
  fs.closeSync(serviceOut);
  if (failed) console.log(`the service's output:\n${fs.readFileSync(serviceLog, "utf8").slice(-4000)}`);
  fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
process.exit(failed ? 1 : 0);
