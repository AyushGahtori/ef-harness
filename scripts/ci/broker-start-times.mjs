// How long the Windows folder helper (tier-c-broker.ps1) takes to start: compiling its C#, and with it compiled before.
// Use on Windows: node scripts/ci/broker-start-times.mjs. Four at once, as four tests or four agents start it.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const script = path.join(root, "packages", "sandbox", "src", "tier-c-d-selector", "tier-c-broker.ps1");
const flags = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File"];

const start = (file) =>
  new Promise((resolve) => {
    const from = Date.now();
    const child = spawn("powershell.exe", [...flags, file, "-Serve"], { windowsHide: true });
    let out = "";
    child.stdout.on("data", (chunk) => {
      out += chunk;
      if (!out.includes("\n")) return;
      child.stdin.end();
      resolve(`${Date.now() - from}${out.includes('"ready":true') ? "" : ` ${out.trim().slice(0, 200)}`}`);
    });
    child.stderr.on("data", (chunk) => console.log(String(chunk).trim()));
    child.on("exit", () => resolve("exited without an answer"));
  });
const round = async (name, file, count) => console.log(`${name}: ${(await Promise.all(Array.from({ length: count }, () => start(file)))).join(", ")} ms`);

await round("first ever, four at once", script, 4);
await round("again, four at once", script, 4);
await round("again, alone", script, 1);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-broker-"));
const source = fs.readFileSync(script, "utf8");
const [before, rest] = source.split('Add-Type -TypeDefinition @"\n');
const at = rest.indexOf('\n"@\n');
const dll = path.join(dir, "broker.dll");
fs.writeFileSync(path.join(dir, "broker.cs"), rest.slice(0, at));
const compile = path.join(dir, "compile.ps1");
fs.writeFileSync(compile, `Add-Type -TypeDefinition ([IO.File]::ReadAllText('${dir}\\broker.cs')) -OutputAssembly '${dll}'`);
const from = Date.now();
const built = spawnSync("powershell.exe", [...flags, compile], { encoding: "utf8" });
console.log(`compile to a file: ${Date.now() - from} ms, ${fs.existsSync(dll) ? fs.statSync(dll).size : "no"} bytes ${built.stderr}`);
const ready = path.join(dir, "ready.ps1");
fs.writeFileSync(ready, `${before}Add-Type -Path '${dll}'\n${rest.slice(at + 4)}`);
await round("compiled before, first, four at once", ready, 4);
await round("compiled before, again, four at once", ready, 4);
await round("compiled before, alone", ready, 1);
