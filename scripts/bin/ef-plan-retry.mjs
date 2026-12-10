#!/usr/bin/env node
// Resume a stopped planning run in the RUNNING dev daemon, without restarting or rebuilding anything.
//
//   node scripts/bin/ef-plan-retry.mjs            # status first, then plan.retry (resumes from the saved checkpoints)
//   node scripts/bin/ef-plan-retry.mjs --status   # only show what the daemon would resume
//
// It opens one short session on the daemon pipe (the same one the window uses), calls `plan.retry`, and leaves. It never
// stops, parks or replaces the daemon. `plan.retry` reuses the saved spec, research, architecture and every feature that
// was already planned (same answers, same checkpoint), so only the unfinished part runs again. It never prints the token.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { currentUsername, devRuntime, pipeRequests } from "./ef.mjs";

const NON_ADMIN = "Run this from a normal, non-admin PowerShell: the daemon refuses a client started as administrator.";

/** True in an elevated Windows shell (fltmc only works there). Always false elsewhere. */
function isElevated() {
  if (process.platform !== "win32") return false;
  try {
    execFileSync("fltmc", [], { stdio: "ignore", windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

if (isElevated()) console.error(`Warning: this shell is running as administrator. ${NON_ADMIN}`);

const statusOnly = process.argv.includes("--status");
const { profileDir, pipePath } = devRuntime({
  env: process.env,
  platform: process.platform,
  username: currentUsername(),
  homedir: os.homedir(),
});

let token = "";
try {
  token = fs.readFileSync(path.join(profileDir, "session.token"), "utf8").trim();
} catch {
  // Reported below.
}
if (token === "") {
  console.error(`No session token in ${profileDir}. Is the EF Harness dev app running?`);
  process.exit(1);
}

const calls = [{ method: "resume.status", params: {} }];
if (!statusOnly) calls.push({ method: "plan.retry", params: { wait: false }, opId: `retry-${crypto.randomUUID()}` });

try {
  const results = await pipeRequests({ pipePath, token, calls, timeoutMs: 30_000 });
  const [hello, status, retry] = results;
  console.log(`daemon pid ${String(hello?.pid ?? "?")} answered.`);
  console.log("resume status:", JSON.stringify(status ?? null));
  if (!statusOnly) console.log("plan.retry:", JSON.stringify(retry ?? null));
  if (!statusOnly) console.log("Planning is running again in the background. Watch the Updates area; it posts progress as it goes.");
} catch (error) {
  const reason = error instanceof Error ? error.message : String(error);
  console.error(`Could not reach the daemon on ${pipePath}: ${reason}`);
  if (/unauthorized/i.test(reason) || isElevated()) console.error(NON_ADMIN);
  process.exit(1);
}
