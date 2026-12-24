#!/usr/bin/env node
// Asks a running EF backend one question over its named pipe, as the app's tray does. Exit 0 only when it answered.
//   node scripts/ci/ask-backend.mjs <profile folder>
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const profile = process.argv[2];
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const ipc = await import(pathToFileURL(path.join(repo, "packages/ipc/dist/index.js")).href);
const ready = JSON.parse(fs.readFileSync(path.join(profile, "harnessd.ready.json"), "utf8"));
const client = new ipc.NamedPipeClient({ pipePath: ready.pipePath, tokenPath: path.join(profile, "session.token"), clientName: "windows-proof", clientVersion: "0.0.0", requestTimeoutMs: 60_000, maxRetries: 2 });
// What each attempt failed on: "attempts exhausted" alone says nothing.
client.on("disconnected", (error) => console.log(`disconnected: ${error?.message ?? "closed"}`));
try {
  await client.start();
} catch (error) {
  console.log(`no answer on ${ready.pipePath}: ${error.message}`);
  process.exit(1);
}
const answer = await client.request("projects.summary", {});
console.log(JSON.stringify(answer).slice(0, 500));
await client.close?.();
process.exit(answer ? 0 : 1);
