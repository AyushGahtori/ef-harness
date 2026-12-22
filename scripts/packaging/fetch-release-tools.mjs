#!/usr/bin/env node
// Downloads the pinned Git, Node and pnpm archives for a release, checks each SHA-256 and unpacks them in the layout
// lib/tools-staging.mjs reads. For the release workflow.
//
//   node scripts/packaging/fetch-release-tools.mjs <folder> [--pins <file>]
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const PINS = path.join(path.dirname(fileURLToPath(import.meta.url)), "release-tools.json");

async function download(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

function unpack(archive, into, stripComponents) {
  // Windows' own tar reads both zip and tgz. Git Bash's tar, first on a runner's PATH there, does not read zip.
  const tar = process.platform === "win32" ? path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";
  execFileSync(tar, ["-xf", archive, "-C", into, `--strip-components=${stripComponents}`], { stdio: "inherit", windowsHide: true });
}

/**
 * @param {string} folder
 * @param {{ tools: { name: string, url: string, sha256: string, stripComponents: number }[] }} pins
 * @param {{ download?: typeof download, unpack?: typeof unpack }} [ports]
 */
export async function fetchReleaseTools(folder, pins, ports = {}) {
  // Every hash is there before anything is downloaded.
  const unfilled = pins.tools.filter((tool) => !/^[0-9a-f]{64}$/i.test(tool.sha256)).map((tool) => tool.name);
  if (unfilled.length > 0) throw new Error(`No SHA-256 for ${unfilled.join(", ")}: fill scripts/packaging/release-tools.json`);
  for (const tool of pins.tools) {
    const bytes = await (ports.download ?? download)(tool.url);
    const actual = crypto.createHash("sha256").update(bytes).digest("hex");
    if (actual !== tool.sha256.toLowerCase()) throw new Error(`${tool.name}: SHA-256 is ${actual}, pinned ${tool.sha256} (${tool.url})`);
    const into = path.join(folder, tool.name);
    fs.mkdirSync(into, { recursive: true });
    const archive = path.join(folder, path.basename(new URL(tool.url).pathname));
    fs.writeFileSync(archive, bytes);
    (ports.unpack ?? unpack)(archive, into, tool.stripComponents);
    fs.rmSync(archive);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const flag = process.argv.indexOf("--pins");
  const folder = process.argv[2];
  if (!folder || folder === "--pins") throw new Error("usage: fetch-release-tools.mjs <folder> [--pins <file>]");
  const pins = JSON.parse(fs.readFileSync(flag >= 0 ? process.argv[flag + 1] : PINS, "utf8"));
  await fetchReleaseTools(path.resolve(folder), pins);
  console.log(`Tools ready in ${path.resolve(folder)}`);
}
