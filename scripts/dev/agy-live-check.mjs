// Checks the real Antigravity CLI behaves the way EF Harness drives it. Run on the machine that has `agy`, signed in:
//   node scripts/dev/agy-live-check.mjs
// At most four tiny turns on gemini-4-hydrogen-medium, in a temporary folder that is removed afterwards.
// Set AGY_BIN when `agy` is somewhere else.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const MODEL = "gemini-4-hydrogen-medium";
const LIMIT_MS = 180_000;

function findAgy() {
  if (process.env.AGY_BIN) return process.env.AGY_BIN;
  const name = process.platform === "win32" ? "agy.exe" : "agy";
  const folders = (process.env.PATH ?? process.env.Path ?? "").split(path.delimiter);
  if (process.platform === "win32") {
    folders.push(path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local"), "agy", "bin"));
  }
  return folders.map((folder) => path.join(folder, name)).find((file) => fs.existsSync(file)) ?? null;
}

/** Error text only, without anything that could identify the account. */
const safe = (text) =>
  String(text)
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, "[email]")
    .replace(/[A-Za-z0-9_\-.]{32,}/g, "[long value]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 240);

const agy = findAgy();
if (!agy) {
  console.log("FAIL  agy was not found. Install it, or set AGY_BIN to its full path.");
  process.exit(1);
}
const root = fs.mkdtempSync(path.join(os.tmpdir(), "ef agy check "));

/** One turn, started the way EF starts it: the prompt is one NDJSON message on stdin. */
function turn({ mode, prompt, model = MODEL, conversation }) {
  const args = ["--input-format", "stream-json", "--output-format", "stream-json", "--mode", mode];
  args.push("--print-timeout", "0", "--disable-slash-commands", "--model", model);
  if (conversation) args.push("--conversation", conversation);
  return new Promise((resolve) => {
    const child = spawn(agy, args, { cwd: root, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true });
      else child.kill("SIGKILL");
    }, LIMIT_MS);
    child.stdout.on("data", (chunk) => (out += chunk.toString("utf8")));
    child.stderr.on("data", (chunk) => (err += chunk.toString("utf8")));
    child.stdin.on("error", () => {});
    const done = (exit) => {
      clearTimeout(timer);
      const events = out.split(/\r?\n/).flatMap((line) => {
        try {
          return [JSON.parse(line)];
        } catch {
          return [];
        }
      });
      const result = events.find((event) => event.event === "result")?.result ?? null;
      // The result line totals the whole conversation; this turn is the sum of its steps.
      const steps = new Map();
      for (const event of events) {
        const step = event.event === "step_update" ? event.step_update : null;
        if (step?.usage) steps.set(step.step_index, step.usage);
      }
      const cacheRead = [...steps.values()].reduce((sum, usage) => sum + (Number(usage.cache_read_tokens) || 0), 0);
      const ok = exit === 0 && result?.status === "SUCCESS" && String(result.response ?? "").trim().length > 0;
      const why = timedOut
        ? "no result in time"
        : safe(result?.error || (result?.status === "SUCCESS" && !ok ? "SUCCESS with an empty response" : err || out || `exit ${exit}`));
      resolve({ exit, ok, result, cacheRead, why, id: result?.conversation_id || events[0]?.conversation_id || "" });
    };
    child.on("error", (error) => {
      err += error.message;
      done(1);
    });
    child.on("close", (code) => done(code ?? 1));
    child.stdin.end(`${JSON.stringify({ event: "user", message: { role: "user", content: prompt } })}\n`);
  });
}

let failed = 0;
function report(pass, name, detail = "") {
  if (!pass) failed += 1;
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? `: ${detail}` : ""}`);
}

try {
  const first = await turn({ mode: "plan", prompt: "Reply with the single word READY." });
  report(first.ok, "stdin message shape", first.ok ? "" : first.why);

  if (first.id) {
    const second = await turn({ mode: "plan", prompt: "Reply with the single word AGAIN.", conversation: first.id });
    const same = second.id === first.id;
    report(
      second.ok && same && second.cacheRead > 0,
      "resume with cache reads",
      second.ok ? `${second.cacheRead} tokens read from cache${same ? "" : ", but a different conversation"}` : second.why,
    );
  } else {
    report(false, "resume with cache reads", "the first turn gave no conversation id");
  }

  const coding = await turn({
    mode: "accept-edits",
    prompt: "Create the file hello.txt in the current folder containing the word OK. Only write files; do not run any command. Then reply DONE.",
  });
  const written = fs.existsSync(path.join(root, "hello.txt"));
  report(written && coding.ok, "coding turn writes a file", written ? (coding.ok ? "" : `file written, but ${coding.why}`) : coding.why);

  const bad = await turn({ mode: "plan", prompt: "Reply READY.", model: "no-such-model" });
  const refused = bad.exit !== 0 && /invalid model|unknown model/i.test(`${bad.result?.error ?? ""} ${bad.why}`);
  report(refused, "bad model error", refused ? "" : bad.why);
} finally {
  try {
    fs.rmSync(root, { recursive: true, force: true });
  } catch {
    console.log(`Could not remove ${root}`);
  }
}
process.exit(failed === 0 ? 0 : 1);
