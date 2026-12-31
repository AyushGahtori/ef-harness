// Each CLI's coding turn against a stand-in that writes a file and prints that CLI's own output format. The formats were
// captured from codex 0.180.0, claude 2.1.358, copilot 1.0.129, gemini 0.74.1, opencode 1.19.6 (each run against a local
// fake model server) and agy 1.5.25. Cursor's is what the parser already assumed.
import { clearAntigravityRefusal } from "../cli-antigravity-policy.js";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assertAttemptContainment } from "../../execution/build-coordinator-support.js";
import { dispatchForeignRuntimeAttempt, type ForeignRuntimeDispatchInput } from "../../execution/foreign-runtime-registry.js";
import {
  SUBSCRIPTION_CLI_IDS,
  parseAntigravityModelsOutput,
  probeSubscriptionCli,
  type SubscriptionCliId,
} from "../cli-command-catalog.js";
import { runCliTurn, type CliTurnRequest } from "../cli-structured-turn.js";

const STAND_IN = `#!/usr/bin/env node
const fs = require('fs');
const argv = process.argv.slice(2);
const env = process.env;
if (argv[0] === 'auth') { console.log('{}'); process.exit(0); }
if (argv[0] === '--version') { console.log('1.5.25'); process.exit(0); }
if (argv[0] === 'models') { console.log('Fetching available models...\\ngemini-4-hydrogen-high\\tHydrogen (High)\\nclaude-opus-5-5-low\\tOpus'); process.exit(0); }
if (argv[0] === 'usage') { console.log('{"status":"SUCCESS"}'); process.exit(0); }
let stdin = '';
process.stdin.on('data', (c) => (stdin += c));
process.stdin.on('end', () => {
  if (env.STAND_IN_LOG) fs.appendFileSync(env.STAND_IN_LOG, JSON.stringify({ argv, stdin, cwd: process.cwd() }) + '\\n');
  if (env.STAND_IN_HANG) { fs.writeFileSync(env.STAND_IN_HANG, String(process.pid)); setInterval(() => {}, 1000); return; }
  const resumed = argv.some((a) => a === 'resume' || a === '--resume' || a === '--session' || a === '--conversation' || a.startsWith('--resume='));
  if (env.STAND_IN_GONE && resumed) { console.error(env.STAND_IN_GONE); process.exitCode = 1; return; }
  if (env.STAND_IN_WRITE) fs.writeFileSync(env.STAND_IN_WRITE, 'written by the stand-in\\n');
  const at = argv.indexOf('--usage-output-file');
  if (at >= 0 && env.STAND_IN_USAGE) fs.writeFileSync(argv[at + 1], env.STAND_IN_USAGE);
  process.stdout.write(env.STAND_IN_OUT || '');
  process.exitCode = Number(env.STAND_IN_EXIT || 0);
});
`;

const jsonl = (...events: unknown[]): string => `${events.map((event) => JSON.stringify(event)).join("\n")}\n`;

interface Turn {
  readonly input: number;
  readonly cached: number;
  readonly output: number;
}

/**
 * What the CLI prints for one turn. `input` counts the cached tokens. `before` is what the conversation used before this
 * turn: Codex, Copilot and Antigravity's result line report running totals.
 */
function standIn(cliId: SubscriptionCliId, turn: Turn, before: Turn = { input: 0, cached: 0, output: 0 }): Record<string, string> {
  const total = { input: before.input + turn.input, cached: before.cached + turn.cached, output: before.output + turn.output };
  const fresh = turn.input - turn.cached;
  switch (cliId) {
    case "codex":
      return {
        STAND_IN_OUT: jsonl(
          { type: "thread.started", thread_id: "codex-1" },
          { type: "turn.started" },
          { type: "item.completed", item: { id: "item_0", type: "agent_message", text: "Done." } },
          { type: "turn.completed", usage: { input_tokens: total.input, cached_input_tokens: total.cached, output_tokens: total.output, reasoning_output_tokens: 0 } },
        ),
      };
    case "claude-code":
      return {
        STAND_IN_OUT: jsonl(
          { type: "system", subtype: "init", session_id: "claude-1" },
          { type: "assistant", session_id: "claude-1", message: { role: "assistant", content: [{ type: "text", text: "Done." }] } },
          { type: "result", subtype: "success", is_error: false, result: "Done.", session_id: "claude-1", usage: { input_tokens: fresh, cache_read_input_tokens: turn.cached, output_tokens: turn.output } },
        ),
      };
    case "cursor":
      return {
        STAND_IN_OUT: jsonl(
          { type: "system", subtype: "init", session_id: "cursor-1" },
          { type: "result", subtype: "success", is_error: false, result: "Done.", session_id: "cursor-1", usage: { input_tokens: turn.input, cached_input_tokens: turn.cached, output_tokens: turn.output } },
        ),
      };
    case "copilot":
      return {
        STAND_IN_OUT: "Done.\n",
        STAND_IN_USAGE: JSON.stringify({ modelMetrics: { m: { usage: { inputTokens: total.input, outputTokens: total.output, cacheReadTokens: total.cached, cacheWriteTokens: 0 } } } }),
      };
    case "gemini":
      return {
        STAND_IN_OUT: jsonl(
          { type: "init", session_id: "gemini-1", model: "gemini-3.8-flash" },
          { type: "message", role: "user", content: "p" },
          { type: "message", role: "assistant", content: "Done.", delta: true },
          { type: "result", status: "success", stats: { total_tokens: turn.input + turn.output, input_tokens: turn.input, output_tokens: turn.output, cached: turn.cached, input: fresh } },
        ),
      };
    case "opencode": {
      // Two steps: the turn is their sum.
      const step = (id: string, input: number, cached: number, output: number) => ({
        type: "step_finish",
        sessionID: "ses_1",
        part: { id, type: "step-finish", tokens: { input, output, reasoning: 0, cache: { read: cached, write: 0 } }, cost: 0 },
      });
      return {
        STAND_IN_OUT: jsonl(
          step("a", fresh - 1, 0, 1),
          { type: "text", sessionID: "ses_1", part: { id: "t", type: "text", text: "Done." } },
          step("b", 1, turn.cached, turn.output - 1),
        ),
      };
    }
    case "antigravity": {
      const step = (index: number, type: string, usage: unknown, extra: object = {}) => ({
        event: "step_update",
        step_update: { conversation_id: "agy-1", step_index: index, state: "DONE", step_type: type, ...(usage ? { usage } : {}), ...extra },
      });
      return {
        STAND_IN_OUT: jsonl(
          { event: "init", conversation_id: "agy-1", init: { model: "gemini-4-hydrogen-high", permission_mode: "request-review" } },
          step(0, "system_message", null, { text_delta: "not part of the answer" }),
          step(1, "tool", { input_tokens: fresh - 1, output_tokens: 1, thinking_tokens: 0, cache_read_tokens: 0 }, { tool_name: "write_file" }),
          step(2, "agent_response", { input_tokens: 1, output_tokens: turn.output - 1, thinking_tokens: 0, cache_read_tokens: turn.cached }, { text_delta: "Done." }),
          {
            event: "result",
            result: {
              conversation_id: "agy-1",
              status: "SUCCESS",
              response: "Done.\n",
              usage: { input_tokens: total.input - total.cached, output_tokens: total.output, thinking_tokens: 0, cache_read_tokens: total.cached },
            },
          },
        ),
      };
    }
  }
}

let dir = "";
let binDir = "";

function binaryFor(name: string): string {
  return path.join(binDir, process.platform === "win32" ? `${name}.cmd` : name);
}

beforeAll(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "ef coding "));
  binDir = path.join(dir, "bin dir");
  mkdirSync(binDir);
  const script = path.join(binDir, "stand-in.cjs");
  writeFileSync(script, STAND_IN);
  for (const name of ["agy", "copilot"]) {
    if (process.platform === "win32") writeFileSync(binaryFor(name), `@echo off\r\n"${process.execPath}" "%~dp0stand-in.cjs" %*\r\n`);
    else {
      writeFileSync(binaryFor(name), STAND_IN);
      chmodSync(binaryFor(name), 0o755);
    }
  }
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** A repository with an attempt worktree, both in folders with spaces. */
function attempt(name: string): { main: string; worktree: string } {
  const main = path.join(dir, `main ${name}`);
  const worktree = path.join(dir, `work tree ${name}`);
  mkdirSync(main);
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd: main, stdio: "pipe" });
  git("init", "-q");
  git("commit", "-q", "--allow-empty", "-m", "base");
  git("worktree", "add", "-q", "--detach", worktree);
  return { main, worktree };
}

function request(cliId: SubscriptionCliId, env: Record<string, string>, more: Partial<CliTurnRequest> = {}): CliTurnRequest {
  return { cliId, mode: "worker", stage: "coding", role: "worker", prompt: "Write it", binaryOverride: binaryFor("agy"), envOverrides: env, ...more };
}

const logged = (file: string): { argv: string[]; stdin: string; cwd: string }[] =>
  readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line) as { argv: string[]; stdin: string; cwd: string });

const FIRST = { input: 1000, cached: 100, output: 10 };
const SECOND = { input: 2000, cached: 1500, output: 20 };
/** EF counts cache reads in the input for every provider but Anthropic, whose figure stays without them. */
const counts = (cliId: SubscriptionCliId, turn: Turn) => ({
  inputTokens: cliId === "claude-code" ? turn.input - turn.cached : turn.input,
  cachedInputTokens: turn.cached,
  outputTokens: turn.output,
});

describe.each(SUBSCRIPTION_CLI_IDS)("%s as a coding worker", (cliId) => {
  it("writes into the worktree, has its usage read, and a write outside the scope is caught", async () => {
    const { main, worktree } = attempt(`scope ${cliId}`);
    const check = () => assertAttemptContainment({ worktreePath: worktree, mainRepoPath: main, mainRepoBaseline: [], writeScope: ["inside.txt"] });
    const result = await runCliTurn(request(cliId, { ...standIn(cliId, FIRST), STAND_IN_WRITE: "inside.txt" }, { cwd: worktree }));
    expect(existsSync(path.join(worktree, "inside.txt"))).toBe(true);
    expect(result.text).toBe("Done.");
    expect(result.usage).toMatchObject(counts(cliId, FIRST));
    await expect(check()).resolves.toBeNull();

    await runCliTurn(request(cliId, { ...standIn(cliId, FIRST), STAND_IN_WRITE: "outside.txt" }, { cwd: worktree }));
    await expect(check()).resolves.toMatchObject({ reason: "out_of_scope_write" });
    await runCliTurn(request(cliId, { ...standIn(cliId, FIRST), STAND_IN_WRITE: path.join(main, "escaped.txt") }, { cwd: worktree }));
    await expect(check()).resolves.toMatchObject({ reason: "containment_escape_main_repo" });
  });

  it("kills the process on abort", async () => {
    const pidFile = path.join(dir, `pid-${cliId}`);
    const abort = new AbortController();
    const running = runCliTurn(request(cliId, { STAND_IN_HANG: pidFile }, { signal: abort.signal }));
    const rejected = expect(running).rejects.toMatchObject({ message: expect.stringContaining("aborted") });
    await expect.poll(() => existsSync(pidFile) && readFileSync(pidFile, "utf8").length > 0, { timeout: 10_000 }).toBe(true);
    const pid = Number(readFileSync(pidFile, "utf8"));
    abort.abort();
    await rejected;
    await expect
      .poll(() => {
        try {
          process.kill(pid, 0);
          return true;
        } catch {
          return false;
        }
      }, { timeout: 10_000 })
      .toBe(false);
  });
});

const RESUME_FLAG: Record<Exclude<SubscriptionCliId, "cursor" | "copilot">, (argv: string[]) => string | undefined> = {
  codex: (argv) => argv[argv.indexOf("resume") + 1],
  "claude-code": (argv) => argv[argv.indexOf("--resume") + 1],
  gemini: (argv) => argv[argv.indexOf("--resume") + 1],
  opencode: (argv) => argv[argv.indexOf("--session") + 1],
  antigravity: (argv) => argv[argv.indexOf("--conversation") + 1],
};

const GONE: Record<Exclude<SubscriptionCliId, "cursor" | "copilot">, string> = {
  codex: "Error: thread/resume: thread/resume failed: no rollout found for thread id codex-1 (code -32600)",
  "claude-code": "No conversation found with session ID: claude-1",
  gemini: 'Error resuming session: Invalid session identifier "gemini-1".',
  opencode: "\u001b[91m\u001b[1mError: \u001b[0mSession not found",
  antigravity: "error: conversation agy-1 not found",
};

const resumable = SUBSCRIPTION_CLI_IDS.filter((id): id is Exclude<SubscriptionCliId, "cursor" | "copilot"> => id !== "cursor" && id !== "copilot");

const HISTORY = ["SYSTEM RULES", "[USER]\nfirst ask"];
const LATER = [...HISTORY, "[ASSISTANT]\nDone.", "[USER]\nsecond ask"];

describe.each(resumable)("%s continues its conversation", (cliId) => {
  const talk = (log: string, turn: Turn, before: Turn | undefined, messages: string[], key: string, extra: Record<string, string> = {}) =>
    runCliTurn(request(cliId, { ...standIn(cliId, turn, before), STAND_IN_LOG: log, ...extra }, { messages, prompt: messages.join("\n\n"), conversationKey: key }));

  it("sends only what is new, and reports that turn's tokens alone", async () => {
    const log = path.join(dir, `resume-${cliId}.log`);
    const first = await talk(log, FIRST, undefined, HISTORY, `k-${cliId}`);
    const second = await talk(log, SECOND, FIRST, LATER, `k-${cliId}`);
    expect(second.resumed).toBe(true);
    expect(second.usage).toMatchObject(counts(cliId, SECOND));
    const [opening, followUp] = logged(log);
    expect(opening!.stdin).toContain("first ask");
    expect(followUp!.stdin).toContain("second ask");
    expect(followUp!.stdin).not.toContain("first ask");
    expect(followUp!.stdin).not.toContain("Done.");
    const id = RESUME_FLAG[cliId](followUp!.argv);
    expect(id).toBe(first.conversationId);
    expect(second.conversationId).toBe(first.conversationId);

    // Handing back `resume` works the same as the remembered name, and another model starts anew.
    const explicit = await runCliTurn(
      request(cliId, { ...standIn(cliId, FIRST, SECOND), STAND_IN_LOG: log }, { messages: [...LATER, "[USER]\nthird"], resume: second.resume }),
    );
    expect(explicit.resumed).toBe(true);
    const switched = await runCliTurn(
      request(cliId, { ...standIn(cliId, FIRST), STAND_IN_LOG: log }, { messages: [...LATER, "[USER]\nthird"], resume: second.resume, model: "another/model" }),
    );
    expect(switched.resumed).toBe(false);
  });

  it("starts once more in full when the conversation is gone", async () => {
    const log = path.join(dir, `gone-${cliId}.log`);
    await talk(log, FIRST, undefined, HISTORY, `g-${cliId}`);
    const again = await talk(log, SECOND, undefined, LATER, `g-${cliId}`, { STAND_IN_GONE: GONE[cliId] });
    expect(again.resumed).toBe(false);
    expect(again.usage).toMatchObject(counts(cliId, SECOND));
    const calls = logged(log);
    expect(calls).toHaveLength(3);
    expect(calls[2]!.stdin).toContain("first ask");
  });
});

// `copilot -p --resume` compacts the history before the turn, so it gets the whole prompt every time.
it("never resumes Copilot CLI", async () => {
  const log = path.join(dir, "copilot-full.log");
  const talk = (messages: string[]) =>
    runCliTurn(request("copilot", { ...standIn("copilot", FIRST), STAND_IN_LOG: log }, { messages, prompt: messages.join("\n\n"), conversationKey: "full" }));
  await talk(HISTORY);
  const second = await talk(LATER);
  expect(second.resumed).toBe(false);
  expect(second.resume).toBeUndefined();
  expect(logged(log)[1]!.stdin).toContain("first ask");
  expect(logged(log)[1]!.argv.some((a) => a.startsWith("--resume"))).toBe(false);
});

describe("Antigravity CLI", () => {
  const onPath = async <T>(run: () => Promise<T>, env: Record<string, string>): Promise<T> => {
    const before = { ...process.env };
    Object.assign(process.env, env, { PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ""}` });
    try {
      return await run();
    } finally {
      for (const key of Object.keys(env)) delete process.env[key];
      process.env.PATH = before.PATH;
    }
  };

  it("sends the prompt as one NDJSON message and never skips permissions", async () => {
    const log = path.join(dir, "agy-shape.log");
    await runCliTurn(request("antigravity", { ...standIn("antigravity", FIRST), STAND_IN_LOG: log }, { prompt: "line one\nline two" }));
    const [call] = logged(log);
    expect(call!.stdin.endsWith("\n")).toBe(true);
    const message = JSON.parse(call!.stdin) as { event: string; message: { role: string; content: string } };
    expect(message).toMatchObject({ event: "user", message: { role: "user" } });
    expect(message.message.content).toContain("line one\nline two");
    expect(message.message.content).toContain("Do not run any shell command");
    expect(call!.argv).toEqual(expect.arrayContaining(["--mode", "accept-edits", "--model", "gemini-4-hydrogen-high"]));
    expect(call!.argv).not.toContain("--dangerously-skip-permissions");
    expect(call!.argv).not.toContain("--effort");
  });

  it("accepts a finished turn without words, and fails no result, a bad model and a spent quota with their own class", async () => {
    const turn = (result: Record<string, unknown>, exit = 0) =>
      runCliTurn(
        request("antigravity", {
          STAND_IN_OUT: jsonl({ event: "step_update", step_update: { step_index: 1, step_type: "agent_response", text_delta: "Let me try" } }, { event: "result", result }),
          STAND_IN_EXIT: String(exit),
        }),
      );
    // Its answer is the files it left. Seen live after a shell command was not run.
    await expect(turn({ conversation_id: "c", status: "SUCCESS", response: "" })).resolves.toMatchObject({ conversationId: "c" });
    const cutShort = request("antigravity", { STAND_IN_OUT: jsonl({ event: "init", conversation_id: "c" }) });
    await expect(runCliTurn(cutShort)).rejects.toThrow("no answer");
    await expect(turn({ conversation_id: "", status: "ERROR", response: "", error: "invalid model selection x" }, 1)).rejects.toMatchObject({
      hint: expect.stringContaining("does not serve this model"),
    });
    await expect(turn({ status: "ERROR", response: "", error: "You are not signed in." }, 1)).rejects.toMatchObject({ failureClass: "auth_required" });
    await expect(turn({ status: "ERROR", response: "", error: "RESOURCE_EXHAUSTED: quota exceeded" }, 1)).rejects.toMatchObject({ failureClass: "quota_exhausted" });
    clearAntigravityRefusal();
  });

  it("is not probed before opt-in, then reads version, sign-in and models", async () => {
    await expect(probeSubscriptionCli("antigravity")).resolves.toMatchObject({ status: "opt_in_required", installed: false, requiresOptIn: true });
    const card = await probeSubscriptionCli("antigravity", { optedIn: true, refreshedPath: `${binDir}${path.delimiter}${process.env.PATH ?? ""}` });
    expect(card).toMatchObject({ status: "ready", version: "1.5.25", signedIn: true, models: ["gemini-4-hydrogen-high", "claude-opus-5-5-low"] });
    expect(parseAntigravityModelsOutput("Fetching available models...\r\ngemini-helium-xhigh\tHelium\r\n")).toEqual(["gemini-helium-xhigh"]);
  });

  it("waits out a short rate limit, and stops for good only when it does not pass", async () => {
    clearAntigravityRefusal();
    const log = path.join(dir, "rate-limit.log");
    const limited = () =>
      runCliTurn(
        request("antigravity", {
          STAND_IN_OUT: jsonl({ event: "result", result: { status: "ERROR", response: "", error: "429 Too Many Requests, retry after 0" } }),
          STAND_IN_EXIT: "1",
          STAND_IN_LOG: log,
        }),
      );
    const starts = () => readFileSync(log, "utf8").trim().split("\n").length;
    await expect(limited()).rejects.toMatchObject({ failureClass: "quota_exhausted" });
    expect(starts()).toBe(3);
    await expect(limited()).rejects.toMatchObject({ failureClass: "quota_exhausted" });
    expect(starts()).toBe(3);
    clearAntigravityRefusal();
  });

  it("codes in the worktree through the runtime dispatch, only when turned on, and resumes for a repair", async () => {
    const { worktree } = attempt("dispatch");
    const log = path.join(dir, "dispatch.log");
    const input = {
      runtime: "antigravity",
      attemptId: "a1",
      taskId: "t1",
      worktreePath: worktree,
      brief: "Build the thing",
      writeScope: ["inside.txt"],
      connection: { model: "gpt-6.2-sol" },
      mcp: { url: "http://127.0.0.1:9/mcp", bearerToken: "t" },
    } as unknown as ForeignRuntimeDispatchInput;
    await expect(dispatchForeignRuntimeAttempt(input)).rejects.toThrow("off until you turn it on");
    await onPath(
      async () => {
        let conversation: { id: string; model: string } | null = null;
        const run = (followUp: string) =>
          dispatchForeignRuntimeAttempt({
            ...input,
            antigravityOptIn: true,
            antigravity: { conversation, followUp, onConversation: (made) => (conversation = made) },
          });
        await run("");
        await run("Fix what failed");
      },
      { ...standIn("antigravity", FIRST), STAND_IN_WRITE: "inside.txt", STAND_IN_LOG: log },
    );
    expect(existsSync(path.join(worktree, "inside.txt"))).toBe(true);
    const [first, repair] = logged(log);
    expect(first!.argv).toContain("gemini-4-hydrogen-high");
    expect(repair!.argv).toContain("--conversation");
    expect(repair!.stdin).toContain("Fix what failed");
    expect(repair!.stdin).not.toContain("Build the thing");
  });
});
